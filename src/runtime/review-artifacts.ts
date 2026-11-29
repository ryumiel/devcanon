import { createHash } from "node:crypto";
import { constants } from "node:fs";
import {
  access,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  rmdir,
  stat,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { TextDecoder } from "node:util";
import { writeTextAtomically } from "./artifacts.js";
import {
  gitPathPairKey,
  isRepoPathIdentity,
  parseGitChangedFilesZ,
  parseGitNameStatusZ,
  parseGitNumstatZ,
} from "./git-diff-parser.js";
import {
  providerBoundGitArgs,
  providerBoundGitEnv,
  runGit,
  runGitRaw,
  runGitStatus,
  runGitStdoutSha256,
} from "./git.js";
import {
  currentReviewAnalysis,
  requireReviewArtifactPath,
  requireWritableAnalysis,
  reviewArtifactPath,
  runAnalysisOperation,
  withReviewAnalysis,
} from "./pr-review-analysis.js";

type RuntimeCommandOutcome =
  | { exitCode: 0; stdout: string; stderr: string }
  | { exitCode: 1; stdout: string; stderr: string }
  | { exitCode: 2; stdout: string; stderr: string }
  | { exitCode: 3; stdout: string; stderr: string };

type JsonObject = Record<string, unknown>;

interface ProviderScopeEvidenceOperations {
  publish?: (targetPath: string, content: string) => Promise<unknown>;
  remove?: (targetPath: string) => Promise<void>;
  validate?: (
    evidenceFile: string,
    evidenceText: string,
    headSha: string,
    evidence: JsonObject,
  ) => Promise<void>;
}

interface ReviewArtifactOptions {
  surface: string;
  headSha: string;
  baseRef: string;
  scopeDecision: string;
  providerScopeEvidenceFile: string;
  expectedSchema: string;
  priorContextKind: string;
  priorContextPath: string;
  provider: string;
  governedPathPattern: string;
  configuredPathPattern: string;
  maxNarrowChangedFiles: string;
  allowAmbiguousFull: string;
  priorThreads: string;
  findingsFile: string;
  reviewBodyFile: string;
  reviewEvent: string;
  reviewPayloadFile: string;
  approvalSummaryFile: string;
  riskSignalsFile: string;
  expectedFindingsFile: string;
  expectedScopeDecisionFile: string;
  expectedReviewedRange: string;
  emitGateResult: boolean;
  providedFlags: string[];
}

const EMPTY_OPTIONS: ReviewArtifactOptions = {
  surface: "",
  headSha: "",
  baseRef: "",
  scopeDecision: "",
  providerScopeEvidenceFile: "",
  expectedSchema: "",
  priorContextKind: "",
  priorContextPath: "",
  provider: "",
  governedPathPattern: "",
  configuredPathPattern: "",
  maxNarrowChangedFiles: "",
  allowAmbiguousFull: "true",
  priorThreads: "",
  findingsFile: "",
  reviewBodyFile: "",
  reviewEvent: "",
  reviewPayloadFile: "",
  approvalSummaryFile: "",
  riskSignalsFile: "",
  expectedFindingsFile: "",
  expectedScopeDecisionFile: "",
  expectedReviewedRange: "",
  emitGateResult: false,
  providedFlags: [],
};

type ApprovalTerminalState =
  | "approved"
  | "approved_with_nits"
  | "blocked"
  | "invalid";

type ApprovalGateResult = "passing" | "blocking";

const BRANCH_REVIEW_GOVERNED_PATH_PATTERN =
  "^(docs/(adr|arch|product-requirements|specs|guidelines)/|MAP\\.md$|AGENTS\\.md$|CONTRIBUTING\\.md$)";
const BRANCH_REVIEW_MAX_NARROW_CHANGED_FILES = "5";

const KNOWN_ESCALATION_REASONS = new Set([
  "not-followup",
  "file-count",
  "governance-path",
  "configured-path",
  "last-reviewed-unusable",
  "public-api",
  "logic-restructure",
  "reviewer-routing-policy",
  "output-schema",
  "install-sync",
  "path-validation-guard",
  "external-invocation-guard",
  "generated-output-renderer",
  "generated-output-contract",
  "source-owned-contract",
  "safety-boundary",
  "broad-scope",
  "architecture-surface",
  "shared-workflow-policy",
  "ambiguous-classification",
]);

const SEMANTIC_ESCALATION_REASONS = new Set([
  "public-api",
  "logic-restructure",
  "reviewer-routing-policy",
  "output-schema",
  "install-sync",
  "path-validation-guard",
  "external-invocation-guard",
  "generated-output-renderer",
  "generated-output-contract",
  "source-owned-contract",
  "safety-boundary",
  "broad-scope",
  "architecture-surface",
  "shared-workflow-policy",
]);

const INITIAL_FULL_ALLOWED_EXTRA_REASONS = new Set([
  ...SEMANTIC_ESCALATION_REASONS,
  "ambiguous-classification",
]);

const PROVIDER_EVIDENCE_SCHEMA = "pr-review/provider-scope-evidence/v2";
const PROVIDER_SCOPE_CAPTURE_SCHEMA = "pr-review/provider-scope-capture/v1";
const PROVIDER_SCOPE_SCRATCH_LEAF = "provider-scope-capture.";
const PROVIDER_SCOPE_SCRATCH_PREFIX = `.ephemeral/${PROVIDER_SCOPE_SCRATCH_LEAF}`;
const PROVIDER_SCOPE_EVIDENCE_READABLE_FIELDS = new Set([
  "provider_pr_diff_base_sha",
  "full_pr_diff_range",
]);
const SCOPE_NOTICE_MODES = new Set(["initial", "follow-up"]);
const DIGEST_PROVENANCE_SCHEMA = "pr-review/digest-provenance/v1";
const CANONICAL_GIT_DIFF_DIALECT = "canonical-git-diff/v1";
const GITHUB_PROVIDER_DIFF_DIALECT = "github-provider-diff/v1";
const LOCAL_INTERPRETATION_HARDENING_FAILURE =
  "canonical Git local interpretation hardening failed";
const OBJECT_GRAPH_HARDENING_FAILURE =
  "canonical Git object graph hardening failed";
const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true });

export const PR_REVIEW_PROVIDER_SCOPE_EVIDENCE_CONTRACT = {
  command_group: "pr-review-provider-scope-evidence",
  major_version: 1,
} as const;

const ACCEPTED_BRANCH_SCOPE_REASON_CODES = new Set([
  "governed_path",
  "file_count",
  "range_validation",
  "language_or_surface_change",
  "semantic_contract_risk",
  "narrow_allowed",
]);

const RESERVED_BRANCH_SCOPE_REASON_CODES = new Set([
  "prior_findings_validation",
]);

const SURFACE_CHANGE_ESCALATION_REASONS = new Set([
  "public-api",
  "reviewer-routing-policy",
  "output-schema",
  "install-sync",
  "generated-output-renderer",
  "generated-output-contract",
  "architecture-surface",
]);

const CONTRACT_RISK_ESCALATION_REASONS = new Set([
  "logic-restructure",
  "path-validation-guard",
  "external-invocation-guard",
  "source-owned-contract",
  "safety-boundary",
  "broad-scope",
  "shared-workflow-policy",
  "ambiguous-classification",
]);

export async function runReviewArtifactsCommand(
  args: readonly string[],
): Promise<RuntimeCommandOutcome> {
  try {
    return await withReviewAnalysis(process.env.REVIEW_ANALYSIS_BINDING, () =>
      runReviewArtifactsCommandInContext(args),
    );
  } catch (error) {
    return {
      exitCode: 1,
      stdout: "",
      stderr: `${error instanceof Error ? error.message : String(error)}\n`,
    };
  }
}

async function runReviewArtifactsCommandInContext(
  args: readonly string[],
): Promise<RuntimeCommandOutcome> {
  try {
    const [commandName, ...rest] = args;
    const options = parseCommonArgs(rest);
    switch (commandName) {
      case "validate-scope-decision":
        await validateScopeDecision(options);
        return ok("");
      case "validate-prior-threads":
        await validatePriorThreads(options);
        return ok("");
      case "validate-diff-anchors":
        await validateDiffAnchors(options);
        return ok("");
      case "compare-approved-payload":
        return ok(await compareApprovedPayload(options));
      case "validate-approval-summary":
        return ok(await validateApprovalSummary(options));
      case "validate-risk-signals":
        await validateRiskSignals(options);
        return ok("");
      default:
        throw new ReviewArtifactsError(
          "usage: review-artifacts.sh validate-scope-decision|validate-prior-threads|validate-diff-anchors|compare-approved-payload|validate-approval-summary|validate-risk-signals",
        );
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { exitCode: 1, stdout: "", stderr: `${message}\n` };
  }
}

export async function runPrReviewProviderScopeEvidenceCommand(
  args: readonly string[],
  operations: ProviderScopeEvidenceOperations = {},
): Promise<RuntimeCommandOutcome> {
  try {
    if (args[0] === "contract") {
      return await runPrReviewProviderScopeEvidenceCommandInContext(
        args,
        operations,
      );
    }
    if (
      [
        "allocate-analysis",
        "seal-analysis",
        "dispose-analysis",
        "analysis-root",
        "analysis-write-root",
      ].includes(args[0] ?? "")
    ) {
      if (args.length !== 1)
        fail("analysis operations do not accept arguments");
      return ok(`${await runAnalysisOperation(args[0] as string)}\n`);
    }
    return await withReviewAnalysis(process.env.REVIEW_ANALYSIS_BINDING, () =>
      runPrReviewProviderScopeEvidenceCommandInContext(args, operations),
    );
  } catch (error) {
    return {
      exitCode: 1,
      stdout: "",
      stderr: `${error instanceof Error ? error.message : String(error)}\n`,
    };
  }
}

async function runPrReviewProviderScopeEvidenceCommandInContext(
  args: readonly string[],
  operations: ProviderScopeEvidenceOperations = {},
): Promise<RuntimeCommandOutcome> {
  try {
    if (
      [
        "materialize-capture",
        "create-scratch",
        "remove-scratch",
        "write",
        "allocate-original",
        "seal-original",
      ].includes(args[0] ?? "")
    )
      requireWritableAnalysis();
    if (args[0] === "contract") {
      if (args.length !== 1) {
        fail("contract does not accept arguments");
      }
      return ok(
        `${JSON.stringify(PR_REVIEW_PROVIDER_SCOPE_EVIDENCE_CONTRACT)}\n`,
      );
    }
    if (["allocate-original", "seal-original"].includes(args[0] ?? "")) {
      return await originalProducerOperation(args[0] as string, args.slice(1));
    }
    if (args[0] === "materialize-capture") {
      return await materializeProviderScopeCapture(args.slice(1));
    }
    if (args[0] === "create-scratch") {
      return await createProviderScopeScratch(args.slice(1));
    }
    if (args[0] === "remove-scratch") {
      return await removeProviderScopeScratch(args.slice(1));
    }
    if (args[0] === "reconcile-fetch") {
      return await reconcileProviderScopeFetch(args.slice(1));
    }
    if (args[0] === "classify-capture") {
      return await classifyProviderScopeCapture(args.slice(1));
    }
    if (args[0] === "read-evidence-field") {
      return await readProviderScopeEvidenceField(args.slice(1));
    }
    if (args[0] === "render-scope-notice") {
      return await renderScopeNotice(args.slice(1));
    }
    if (args[0] !== "write") {
      fail(
        "usage: pr-review-provider-scope-evidence contract|allocate-original|seal-original|materialize-capture|create-scratch|remove-scratch|reconcile-fetch|classify-capture|read-evidence-field|render-scope-notice|write --head-sha <sha> --capture-file <path>",
      );
    }
    const headSha = requiredProducerOption(args.slice(1), "--head-sha");
    const captureFile = requiredProducerOption(args.slice(1), "--capture-file");
    if (args.length !== 5) {
      fail("write accepts only --head-sha and --capture-file");
    }
    await requireRepoRoot();
    await validateHeadShaCommit(headSha);
    await assertReadableFile("--capture-file", captureFile);
    validateSuffix(
      "--capture-file",
      captureFile,
      "-provider-scope-capture.json",
    );
    const expectedCaptureFile = await expectedProviderScopeCapturePath(headSha);
    if (captureFile !== expectedCaptureFile) {
      fail("provider scope capture path mismatch");
    }
    const capture = await readSingleJsonObject(
      captureFile,
      "provider scope capture JSON validation failed",
    );
    validateProviderScopeCaptureShape(capture);
    if (stringField(capture, "headRefOid") !== headSha) {
      fail("provider scope capture head mismatch");
    }
    await assertProviderBoundGitPreflight();
    const currentHead = (await providerBoundGit(["rev-parse", "HEAD"])).trim();
    if (currentHead !== headSha) {
      fail("--head-sha must match current repository HEAD");
    }

    const evidence = await providerScopeEvidenceFromCapture(capture, headSha);
    const evidenceFile = await expectedProviderScopeEvidencePath(headSha);
    await assertWritableProviderScopeEvidenceTarget(evidenceFile);
    const evidenceText = `${JSON.stringify(evidence, null, 2)}\n`;
    await (operations.publish ?? writeTextAtomically)(
      evidenceFile,
      evidenceText,
    );
    try {
      await (operations.validate ?? validateWrittenProviderScopeEvidence)(
        evidenceFile,
        evidenceText,
        headSha,
        evidence,
      );
    } catch (err) {
      await (operations.remove ?? removeProviderScopeEvidenceFile)(
        evidenceFile,
      );
      throw err;
    }
    try {
      await (operations.remove ?? removeProviderScopeEvidenceFile)(captureFile);
    } catch {
      fail("provider scope capture deletion failed after evidence publication");
    }
    return ok(`${evidenceFile}\n`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { exitCode: 1, stdout: "", stderr: `${message}\n` };
  }
}

type ReviewFileId = number | string;

export interface ReviewFileIdentity {
  dev: ReviewFileId;
  ino: ReviewFileId;
}

function encodeReviewFileId(value: bigint): ReviewFileId {
  const numeric = Number(value);
  return Number.isSafeInteger(numeric) ? numeric : value.toString();
}

export function encodeReviewFileIdentity(stat: {
  dev: bigint;
  ino: bigint;
}): ReviewFileIdentity {
  return {
    dev: encodeReviewFileId(stat.dev),
    ino: encodeReviewFileId(stat.ino),
  };
}

export function isReviewFileId(value: unknown): value is ReviewFileId {
  if (Number.isSafeInteger(value)) return true;
  if (typeof value !== "string" || !/^-?[1-9][0-9]{15,19}$/u.test(value))
    return false;
  const exact = BigInt(value);
  // Filesystem stats can carry signed or unsigned 64-bit values.
  return (
    exact >= -(1n << 63n) &&
    exact < 1n << 64n &&
    !Number.isSafeInteger(Number(exact))
  );
}

export function matchesReviewFileIdentity(
  stat: { dev: bigint; ino: bigint },
  expected: ReviewFileIdentity,
): boolean {
  const identity = encodeReviewFileIdentity(stat);
  return identity.dev === expected.dev && identity.ino === expected.ino;
}

export interface ProviderScopeSnapshot extends ReviewFileIdentity {
  resource: string;
  entries: (ReviewFileIdentity & { name: string; sha256: string })[];
}
export interface OriginalReviewArtifact extends ProviderScopeSnapshot {
  schema: "pr-review/original-artifact/v1";
  producer: "pr-review/provider-scope";
  operation_id: string;
  repository: string;
  pr_number: number;
  worktree_path: string;
  old_head: string;
  production: "allocated" | "sealed";
}

// Parse all object members before JSON.parse so duplicate keys cannot disappear.
export function parseOriginalReviewJson(text: string): unknown {
  let position = 0;
  function whitespace() {
    while (/\s/u.test(text[position] ?? "") && position < text.length)
      position++;
  }
  function stringToken(): string {
    const start = position++;
    while (position < text.length) {
      const char = text[position++];
      if (char === "\\") position++;
      else if (char === '"') return JSON.parse(text.slice(start, position));
    }
    fail("invalid original review JSON string");
  }
  function value(): void {
    whitespace();
    const char = text[position];
    if (char === "{") {
      position++;
      whitespace();
      const members = new Set<string>();
      if (text[position] === "}") {
        position++;
        return;
      }
      for (;;) {
        whitespace();
        if (text[position] !== '"') fail("invalid original review JSON member");
        const key = stringToken();
        if (members.has(key))
          fail(`duplicate original review JSON member: ${key}`);
        members.add(key);
        whitespace();
        if (text[position++] !== ":")
          fail("invalid original review JSON member");
        value();
        whitespace();
        const delimiter = text[position++];
        if (delimiter === "}") return;
        if (delimiter !== ",") fail("invalid original review JSON object");
      }
    }
    if (char === "[") {
      position++;
      whitespace();
      if (text[position] === "]") {
        position++;
        return;
      }
      for (;;) {
        value();
        whitespace();
        const delimiter = text[position++];
        if (delimiter === "]") return;
        if (delimiter !== ",") fail("invalid original review JSON array");
      }
    }
    if (char === '"') {
      stringToken();
      return;
    }
    const token =
      /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/u.exec(
        text.slice(position),
      );
    if (!token) fail("invalid original review JSON value");
    position += token[0].length;
  }
  value();
  whitespace();
  if (position !== text.length)
    fail("invalid original review JSON trailing bytes");
  return JSON.parse(text);
}

export function assertClosedOriginalObject(
  value: unknown,
  keys: readonly string[],
): asserts value is JsonObject {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).sort().join("\0") !== [...keys].sort().join("\0")
  )
    fail("original review input has missing or unknown members");
}

export async function readOriginalReviewRecord(
  file: string,
): Promise<OriginalReviewArtifact> {
  await assertOriginalRecordPath(file);
  const record = parseOriginalReviewJson(await readFile(file, "utf8"));
  validateOriginalReviewRecord(record);
  return record;
}

export function validateProviderScopeSnapshot(
  value: unknown,
): asserts value is ProviderScopeSnapshot {
  assertClosedOriginalObject(value, ["resource", "dev", "ino", "entries"]);
  if (
    typeof value.resource !== "string" ||
    !isReviewFileId(value.dev) ||
    !isReviewFileId(value.ino) ||
    !Array.isArray(value.entries)
  )
    fail("invalid provider scratch snapshot");
  validateProviderScopeScratchPath(value.resource);
  const names = new Set<string>();
  for (const entry of value.entries) {
    assertClosedOriginalObject(entry, ["name", "sha256", "dev", "ino"]);
    if (
      typeof entry.name !== "string" ||
      !/^[A-Za-z0-9_.-]+$/u.test(entry.name) ||
      entry.name === "." ||
      entry.name === ".." ||
      names.has(entry.name) ||
      typeof entry.sha256 !== "string" ||
      !/^[a-f0-9]{64}$/u.test(entry.sha256) ||
      !isReviewFileId(entry.dev) ||
      !isReviewFileId(entry.ino)
    )
      fail("invalid original producer entries");
    names.add(entry.name);
  }
}
function validateOriginalReviewRecord(
  value: unknown,
): asserts value is OriginalReviewArtifact {
  assertClosedOriginalObject(value, [
    "schema",
    "producer",
    "operation_id",
    "repository",
    "pr_number",
    "worktree_path",
    "old_head",
    "resource",
    "dev",
    "ino",
    "production",
    "entries",
  ]);
  if (
    value.schema !== "pr-review/original-artifact/v1" ||
    value.producer !== "pr-review/provider-scope" ||
    typeof value.operation_id !== "string" ||
    !/^[a-zA-Z0-9_-]+$/u.test(value.operation_id) ||
    typeof value.repository !== "string" ||
    !/^[^/\s]+\/[^/\s]+$/u.test(value.repository) ||
    !Number.isSafeInteger(value.pr_number) ||
    Number(value.pr_number) <= 0 ||
    typeof value.worktree_path !== "string" ||
    !path.isAbsolute(value.worktree_path) ||
    typeof value.old_head !== "string" ||
    !/^[a-f0-9]{40}$/u.test(value.old_head) ||
    !["allocated", "sealed"].includes(String(value.production))
  )
    fail("invalid original producer record");
  validateProviderScopeSnapshot({
    resource: value.resource,
    dev: value.dev,
    ino: value.ino,
    entries: value.entries,
  });
  if (
    value.production === "sealed" &&
    (value.entries as unknown[]).length === 0
  )
    fail("sealed original production has no exact bytes");
}

export async function assertOriginalRecordPath(
  file: string,
  allowAbsent = false,
): Promise<void> {
  if (
    !path.isAbsolute(file) ||
    path.resolve(file) !== file ||
    path.basename(path.dirname(file)) !== ".ephemeral"
  )
    fail(
      "original record must be a physical absolute direct-child .ephemeral path",
    );
  const parent = path.dirname(file);
  const parentStat = await lstat(parent);
  if (
    !parentStat.isDirectory() ||
    parentStat.isSymbolicLink() ||
    (await realpath(parent)) !== parent
  )
    fail("original record parent must be physical");
  const entry = await lstat(file).catch((err) => {
    if (allowAbsent && (err as NodeJS.ErrnoException).code === "ENOENT")
      return null;
    throw err;
  });
  if (entry && (!entry.isFile() || entry.isSymbolicLink()))
    fail("original record must be a regular nonsymlink file");
}

export async function snapshotOriginalReviewResource(
  record: ProviderScopeSnapshot & { worktree_path: string },
): Promise<ProviderScopeSnapshot["entries"]> {
  if ((await realpath(record.worktree_path)) !== record.worktree_path)
    fail("original worktree must be physical");
  const ephemeral = path.join(record.worktree_path, ".ephemeral");
  if (
    (await realpath(ephemeral)) !== ephemeral ||
    (await lstat(ephemeral)).isSymbolicLink()
  )
    fail("original resource parent must be physical");
  const target = path.join(record.worktree_path, record.resource);
  const before = await lstat(target, { bigint: true });
  if (
    before.isSymbolicLink() ||
    !before.isDirectory() ||
    !matchesReviewFileIdentity(before, record)
  )
    fail("original resource identity changed");
  const names = (await readdir(target)).sort();
  const entries: OriginalReviewArtifact["entries"] = [];
  for (const name of names) {
    const leaf = path.join(target, name);
    const first = await lstat(leaf, { bigint: true });
    if (!first.isFile() || first.isSymbolicLink())
      fail("original resource entries must be regular nonsymlink files");
    const bytes = await readFile(leaf);
    const last = await lstat(leaf, { bigint: true });
    if (
      !last.isFile() ||
      last.isSymbolicLink() ||
      first.dev !== last.dev ||
      first.ino !== last.ino
    )
      fail("original resource entry changed");
    entries.push({
      name,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      ...encodeReviewFileIdentity(first),
    });
  }
  const after = await lstat(target, { bigint: true });
  if (before.dev !== after.dev || before.ino !== after.ino)
    fail("original resource identity changed");
  return entries;
}

async function originalProducerOperation(
  command: string,
  args: readonly string[],
): Promise<RuntimeCommandOutcome> {
  const recordFile = requiredProducerOption(args, "--record-file");
  if (args.length !== 2) fail("invalid original producer operation arguments");
  await requireRepoRoot();
  const root = await realpath(process.cwd());
  await assertOriginalRecordPath(recordFile, true);
  if (path.dirname(path.dirname(recordFile)) === root)
    fail(
      "original producer evidence must live in the physical primary outside the disposable worktree",
    );
  const common = (
    await git(["rev-parse", "--path-format=absolute", "--git-common-dir"])
  ).trim();
  const primaryCommon = (
    await runGit(
      [
        "-C",
        path.dirname(path.dirname(recordFile)),
        "rev-parse",
        "--path-format=absolute",
        "--git-common-dir",
      ],
      { cwd: root },
    )
  ).stdout.trim();
  if ((await realpath(common)) !== (await realpath(primaryCommon)))
    fail("original record primary repository mismatch");
  const recordRoot = path.dirname(path.dirname(recordFile));
  const primaryGitDirectory = (
    await runGit(
      ["-C", recordRoot, "rev-parse", "--path-format=absolute", "--git-dir"],
      { cwd: root },
    )
  ).stdout.trim();
  const primaryToplevel = (
    await runGit(
      [
        "-C",
        recordRoot,
        "rev-parse",
        "--path-format=absolute",
        "--show-toplevel",
      ],
      { cwd: root },
    )
  ).stdout.trim();
  if (
    (await realpath(primaryToplevel)) !== recordRoot ||
    (await realpath(primaryGitDirectory)) !== (await realpath(primaryCommon))
  )
    fail(
      "original record destination must be the physical primary Git worktree",
    );

  if (command === "allocate-original") {
    if (await lstat(recordFile).catch(() => null))
      fail("original record already exists");
    await assertEphemeralDirectory();
    await mkdir(".ephemeral", { recursive: true });
    if (
      !/^[^/\s]+\/[^/\s]+$/u.test(process.env.REPOSITORY ?? "") ||
      !Number.isSafeInteger(Number(process.env.PR_NUMBER)) ||
      Number(process.env.PR_NUMBER) <= 0
    )
      fail("original production requires exact repository and PR identity");
    const resource = await mkdtemp(PROVIDER_SCOPE_SCRATCH_PREFIX);
    const entry = await lstat(resource, { bigint: true });
    const record: OriginalReviewArtifact = {
      schema: "pr-review/original-artifact/v1",
      producer: "pr-review/provider-scope",
      operation_id: path.basename(resource),
      repository: process.env.REPOSITORY ?? "",
      pr_number: Number(process.env.PR_NUMBER),
      worktree_path: root,
      old_head: (await git(["rev-parse", "HEAD"])).trim(),
      resource,
      ...encodeReviewFileIdentity(entry),
      production: "allocated",
      entries: [],
    };
    // The mkdtemp basename uses a dot; use a closed operation identifier.
    record.operation_id = record.operation_id.replaceAll(".", "_");
    validateOriginalReviewRecord(record);
    try {
      await writeFile(recordFile, `${JSON.stringify(record)}\n`, {
        flag: "wx",
      });
    } catch (err) {
      const allocation = path.join(root, resource);
      let released = false;
      let removalAttempted = false;
      try {
        const current = await lstat(allocation, { bigint: true });
        if (
          current.isDirectory() &&
          !current.isSymbolicLink() &&
          current.dev === entry.dev &&
          current.ino === entry.ino &&
          (await readdir(allocation)).length === 0
        ) {
          const verified = await lstat(allocation, { bigint: true });
          if (
            verified.isDirectory() &&
            !verified.isSymbolicLink() &&
            verified.dev === entry.dev &&
            verified.ino === entry.ino
          ) {
            removalAttempted = true;
            await rmdir(allocation);
            released = !(await lstat(allocation).catch(
              (error: NodeJS.ErrnoException) => {
                if (error.code === "ENOENT") return null;
                throw error;
              },
            ));
          }
        }
      } catch {
        // Uncertain, replaced or nonempty allocations retain their exact custody.
      }
      if (removalAttempted && !released) {
        try {
          await lstat(allocation);
        } catch (error) {
          released = (error as NodeJS.ErrnoException).code === "ENOENT";
        }
      }
      const cause = err instanceof Error ? err.message : String(err);
      return {
        exitCode: 1,
        stdout: released ? "" : `${resource}\n`,
        stderr: `original receipt publication failed: ${cause}; ${released ? "released empty allocation" : "retained allocation"}: ${resource}\n`,
      };
    }
    return ok(`${resource}\n`);
  }
  const record = await readOriginalReviewRecord(recordFile);
  if (
    record.worktree_path !== root ||
    record.old_head !== (await git(["rev-parse", "HEAD"])).trim() ||
    record.repository !== process.env.REPOSITORY ||
    record.pr_number !== Number(process.env.PR_NUMBER)
  )
    fail("original producer association mismatch");
  const entries = await snapshotOriginalReviewResource(record);
  if (record.production !== "allocated") {
    if (JSON.stringify(entries) !== JSON.stringify(record.entries))
      fail("original produced bytes changed");
    return ok(`${recordFile}\n`);
  }
  if (entries.length === 0) fail("original production has no bytes");
  const sealed: OriginalReviewArtifact = {
    ...record,
    production: "sealed",
    entries,
  };
  validateOriginalReviewRecord(sealed);
  await writeTextAtomically(recordFile, `${JSON.stringify(sealed)}\n`);
  return ok(`${recordFile}\n`);
}

async function createProviderScopeScratch(
  args: readonly string[],
): Promise<RuntimeCommandOutcome> {
  if (args.length !== 0) {
    fail("create-scratch does not accept arguments");
  }
  await requireRepoRoot();
  await assertEphemeralDirectory();
  await mkdir(".ephemeral", { recursive: true });
  return ok(`${await mkdtemp(PROVIDER_SCOPE_SCRATCH_PREFIX)}\n`);
}

async function removeProviderScopeScratch(
  args: readonly string[],
): Promise<RuntimeCommandOutcome> {
  const scratch = requiredProducerOption(args, "--scratch-dir");
  if (args.length === 4 && args[2] === "--expected-snapshot-file") {
    const { runGuardedProviderScopeCleanup } = await import(
      "./pr-review-leases.js"
    );
    return runGuardedProviderScopeCleanup(scratch, args[3] as string);
  }
  if (args.length !== 2) {
    fail("remove-scratch accepts only --scratch-dir");
  }
  await requireRepoRoot();
  await assertEphemeralDirectory();
  validateProviderScopeScratchPath(scratch);
  const entry = await lstat(scratch).catch(() => null);
  if (entry !== null && (entry.isSymbolicLink() || !entry.isDirectory())) {
    fail(`provider capture scratch directory is invalid: ${scratch}`);
  }
  if (entry !== null) {
    const entries = await readdir(scratch);
    for (const name of entries) {
      if (
        ["failed-scope.json", "second-failed-scope.json"].includes(name) ||
        (["validator.stderr", "second-validator.stderr"].includes(name) &&
          (await lstat(path.join(scratch, name))).size > 0)
      )
        fail(
          "failed scope scratch requires supported original-proven retirement",
        );
    }
  }
  await rm(scratch, { recursive: true, force: true });
  return ok("");
}

async function reconcileProviderScopeFetch(
  args: readonly string[],
): Promise<RuntimeCommandOutcome> {
  const scratch = requiredProducerOption(args, "--scratch-dir");
  if (args.length !== 2) {
    fail("reconcile-fetch accepts only --scratch-dir");
  }
  await requireRepoRoot();
  validateProviderScopeScratchPath(scratch);
  const fetched = await readSingleJsonObject(
    `${scratch}/pr.json`,
    "provider capture PR JSON validation failed",
  );
  const recheck = await readSingleJsonObject(
    `${scratch}/recheck.json`,
    "provider capture recheck JSON validation failed",
  );
  const stable =
    stringField(fetched, "baseRefOid") === stringField(recheck, "baseRefOid") &&
    stringField(fetched, "headRefOid") === stringField(recheck, "headRefOid");
  return stable ? ok("") : { exitCode: 1, stdout: "", stderr: "" };
}

async function classifyProviderScopeCapture(
  args: readonly string[],
): Promise<RuntimeCommandOutcome> {
  const captureFile = requiredProducerOption(args, "--capture-file");
  const baseOid = requiredProducerOption(args, "--base-oid");
  const repository = requiredProducerOption(args, "--repository");
  const prNumber = requiredProducerOption(args, "--pr-number");
  const headSha = requiredProducerOption(args, "--head-sha");
  if (args.length !== 10) {
    fail("classify-capture accepts five options");
  }
  const expectedPrNumber = Number(prNumber);
  if (!Number.isInteger(expectedPrNumber)) {
    fail("--pr-number must be an integer");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(captureFile, "utf8")) as unknown;
  } catch {
    return unclassifiableProviderScopeCapture();
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return unclassifiableProviderScopeCapture();
  }
  const capture = parsed as JsonObject;
  const provider = capture.provider;
  const capturedRepository = capture.repository;
  const capturedPrNumber = capture.pr_number;
  const capturedBaseRefOid = capture.baseRefOid;
  const capturedHeadRefOid = capture.headRefOid;
  if (
    typeof provider !== "string" ||
    typeof capturedRepository !== "string" ||
    typeof capturedPrNumber !== "number" ||
    !Number.isInteger(capturedPrNumber) ||
    typeof capturedBaseRefOid !== "string" ||
    typeof capturedHeadRefOid !== "string"
  ) {
    return unclassifiableProviderScopeCapture();
  }
  const binds =
    provider === "github" &&
    capturedRepository === repository &&
    capturedPrNumber === expectedPrNumber &&
    capturedBaseRefOid === baseOid &&
    capturedHeadRefOid === headSha;
  return binds ? ok("") : { exitCode: 2, stdout: "", stderr: "" };
}

function unclassifiableProviderScopeCapture(): RuntimeCommandOutcome {
  return { exitCode: 3, stdout: "", stderr: "" };
}

async function readProviderScopeEvidenceField(
  args: readonly string[],
): Promise<RuntimeCommandOutcome> {
  const evidenceFile = requiredProducerOption(args, "--evidence-file");
  const field = requiredProducerOption(args, "--field");
  if (args.length !== 4) {
    fail("read-evidence-field accepts only --evidence-file and --field");
  }
  if (!PROVIDER_SCOPE_EVIDENCE_READABLE_FIELDS.has(field)) {
    fail(`unsupported provider scope evidence field: ${field}`);
  }
  await requireRepoRoot();
  validateDirectChildPath("provider scope evidence", evidenceFile);
  validateSuffix(
    "provider scope evidence",
    evidenceFile,
    "-provider-scope-evidence.json",
  );
  const evidence = await readSingleJsonObject(
    evidenceFile,
    "provider scope evidence JSON validation failed",
  );
  const value = evidence[field];
  if (typeof value !== "string" || value.length === 0) {
    fail(`provider scope evidence ${field} is missing or invalid`);
  }
  return ok(`${value}\n`);
}

async function renderScopeNotice(
  args: readonly string[],
): Promise<RuntimeCommandOutcome> {
  const scopeDecisionFile = requiredProducerOption(
    args,
    "--scope-decision-file",
  );
  if (args.length !== 2) {
    fail("render-scope-notice accepts only --scope-decision-file");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(scopeDecisionFile, "utf8")) as unknown;
  } catch {
    fail("scope decision is unreadable or malformed");
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    fail("scope decision is unreadable or malformed");
  }
  const scope = parsed as JsonObject;
  const mode = scope.mode;
  const isFollowupNarrow = scope.is_followup_narrow;
  const changedFiles = scope.changed_files;
  if (
    typeof mode !== "string" ||
    !SCOPE_NOTICE_MODES.has(mode) ||
    typeof isFollowupNarrow !== "boolean" ||
    !Array.isArray(changedFiles) ||
    !changedFiles.every((file) => typeof file === "string") ||
    (mode === "initial" && isFollowupNarrow)
  ) {
    fail("scope decision schema validation failed");
  }
  const selection = isFollowupNarrow ? "narrow" : "full";
  return ok(
    `PR review scope: mode=${mode}, selection=${selection}, selected files=${changedFiles.length}. Review is continuing.\n`,
  );
}

export function extractPreFindingsMarkdown(playReviewOutput: string): string {
  const preFindings: string[] = [];
  for (const line of playReviewOutput.split("\n")) {
    if (/^## Findings[ \t\v\f\r]*$/u.test(line)) {
      break;
    }
    preFindings.push(line);
  }
  const markdown = preFindings.join("\n").replace(/\n+$/u, "");
  if (markdown.length === 0) {
    return "";
  }
  const lead = preFindings.find((line) => /\S/u.test(line));
  if (lead?.startsWith("## ")) {
    fail(
      "pre-findings markdown must start with narrative lead before headings",
    );
  }
  return `${markdown}\n`;
}

function validateProviderScopeScratchPath(scratch: string): void {
  // Fetch scratch is a sibling of analysis artifacts, with its own path contract.
  if (
    scratch.includes("..") ||
    !/^\.ephemeral\/provider-scope-capture\.[^/\\\0]+$/u.test(scratch)
  ) {
    fail(`provider capture scratch path validation failed: ${scratch}`);
  }
}

async function materializeProviderScopeCapture(
  args: readonly string[],
): Promise<RuntimeCommandOutcome> {
  const headSha = requiredProducerOption(args, "--head-sha");
  const captureFile = requiredProducerOption(args, "--capture-file");
  const captureTmpFile = requiredProducerOption(args, "--capture-tmp-file");
  const prFile = requiredProducerOption(args, "--pr-file");
  const filesFile = requiredProducerOption(args, "--files-file");
  const diffFile = requiredProducerOption(args, "--diff-file");
  const repository = requiredProducerOption(args, "--repository");
  if (args.length !== 14) {
    fail("materialize-capture accepts seven options");
  }
  await requireRepoRoot();
  await validateHeadShaCommit(headSha);
  await validateCurrentHead(headSha);
  await assertEphemeralDirectory();
  if (captureFile !== (await expectedProviderScopeCapturePath(headSha))) {
    fail("provider scope capture path mismatch");
  }
  validateDirectChildPath("provider scope capture", captureFile);
  const existingCapture = await lstat(captureFile).catch(() => null);
  if (existingCapture !== null) {
    fail("provider scope capture target already exists");
  }
  await assertProviderCaptureScratchFiles(
    captureTmpFile,
    prFile,
    filesFile,
    diffFile,
  );
  const pr = await readSingleJsonObject(
    prFile,
    "provider capture PR JSON validation failed",
  );
  const pages = JSON.parse(await readFile(filesFile, "utf8")) as unknown;
  if (!Array.isArray(pages) || !pages.every(Array.isArray)) {
    fail("provider capture files JSON validation failed");
  }
  const baseRefOid = stringField(pr, "baseRefOid");
  const headRefOid = stringField(pr, "headRefOid");
  if (!isSha(baseRefOid) || headRefOid !== headSha || !isSha(headRefOid)) {
    fail("provider capture PR binding mismatch");
  }
  const providerFiles = pages.flat().map((value) => {
    const file = value as JsonObject;
    const status = stringField(file, "status");
    if (status === "copied") {
      fail("GitHub copied file status is unsupported");
    }
    return {
      path: stringField(file, "filename"),
      status,
      previous_path:
        typeof file.previous_filename === "string"
          ? file.previous_filename
          : null,
      additions: numberField(file, "additions"),
      deletions: numberField(file, "deletions"),
      changes: numberField(file, "changes"),
      patch_base64: null,
    };
  });
  const capture = {
    schema: PROVIDER_SCOPE_CAPTURE_SCHEMA,
    provider: "github",
    repository,
    pr_number: numberField(pr, "number"),
    baseRefOid,
    headRefOid,
    evidence_complete: true,
    provider_files: providerFiles,
    provider_diff: {
      dialect: GITHUB_PROVIDER_DIFF_DIALECT,
      content_base64: (await readFile(diffFile)).toString("base64"),
    },
  };
  validateProviderScopeCaptureShape(capture);
  await writeFile(captureTmpFile, `${JSON.stringify(capture)}\n`, {
    encoding: "utf8",
    flag: "wx",
  });
  if (process.env.CAPTURE_MATERIALIZER_STOP_BEFORE_PUBLISH === "1") {
    return {
      exitCode: 1,
      stdout: "",
      stderr: "capture publication interrupted\n",
    };
  }
  await link(captureTmpFile, captureFile);
  return ok("");
}

async function assertProviderCaptureScratchFiles(
  captureTmpFile: string,
  prFile: string,
  filesFile: string,
  diffFile: string,
): Promise<void> {
  const ephemeral = await realpath(".ephemeral").catch(() =>
    fail(".ephemeral must be a real directory"),
  );
  const scratchParent = path.dirname(captureTmpFile);
  const scratchEntry = await lstat(scratchParent).catch(() => null);
  if (
    scratchEntry === null ||
    scratchEntry.isSymbolicLink() ||
    !scratchEntry.isDirectory()
  ) {
    fail("provider capture scratch directory is invalid");
  }
  const scratch = await realpath(scratchParent).catch(() =>
    fail("provider capture scratch directory is invalid"),
  );
  if (
    path.dirname(scratch) !== ephemeral ||
    !path.basename(scratch).startsWith("provider-scope-capture.")
  ) {
    fail("provider capture scratch directory is invalid");
  }
  const temporary = await lstat(captureTmpFile).catch(() => null);
  if (temporary !== null || path.basename(captureTmpFile) !== "capture.json") {
    fail("provider capture temp file is invalid");
  }
  for (const [label, file, leaf] of [
    ["PR", prFile, "pr.json"],
    ["files", filesFile, "files.json"],
    ["diff", diffFile, "full.diff"],
  ] as const) {
    if (path.dirname(file) !== scratchParent || path.basename(file) !== leaf) {
      fail(`provider capture ${label} file is invalid`);
    }
    const entry = await lstat(file).catch(() => null);
    if (entry === null || entry.isSymbolicLink() || !entry.isFile()) {
      fail(`provider capture ${label} file is invalid`);
    }
    await access(file, constants.R_OK).catch(() =>
      fail(`provider capture ${label} file is unreadable`),
    );
  }
}

async function validateWrittenProviderScopeEvidence(
  evidenceFile: string,
  evidenceText: string,
  headSha: string,
  evidence: JsonObject,
): Promise<void> {
  await validatePrReviewProviderEvidence(
    {
      artifacts: {
        provider_scope_evidence_file: evidenceFile,
        provider_scope_evidence_sha256: createHash("sha256")
          .update(evidenceText)
          .digest("hex"),
      },
    },
    {
      ...EMPTY_OPTIONS,
      headSha,
      baseRef: stringField(evidence, "provider_pr_diff_base_sha"),
      providerScopeEvidenceFile: evidenceFile,
    },
  );
}

async function removeProviderScopeEvidenceFile(file: string): Promise<void> {
  await rm(file);
}

function requiredProducerOption(args: readonly string[], flag: string): string {
  const index = args.indexOf(flag);
  if (index === -1 || index + 1 >= args.length || args[index + 1] === "") {
    fail(`${flag} is required`);
  }
  if (args.indexOf(flag, index + 1) !== -1) {
    fail(`${flag} may be supplied only once`);
  }
  return args[index + 1] as string;
}

async function providerScopeEvidenceFromCapture(
  capture: JsonObject,
  headSha: string,
): Promise<JsonObject> {
  validateProviderScopeCaptureShape(capture);
  const baseRefOid = stringField(capture, "baseRefOid");
  if (!(await providerBoundGitRefExists(`${baseRefOid}^{commit}`))) {
    fail("provider scope capture baseRefOid does not resolve");
  }
  const mergeBases = await providerBoundGitMergeBases(baseRefOid, headSha);
  if (mergeBases.length !== 1 || mergeBases[0] === headSha) {
    fail("provider PR diff base must equal single merge base");
  }
  const providerPrDiffBase = mergeBases[0] as string;
  const range = `${providerPrDiffBase}..${headSha}`;
  await requireProviderBoundRangeExists(range);
  const captureFiles = normalizedCaptureEntries(
    arrayField(capture, "provider_files"),
  );
  validateNoDuplicateCaptureFileEntries(captureFiles);
  if (
    captureFiles.length > 0 &&
    captureFiles.some((entry) => entry.patch_base64 === null) &&
    captureFiles.some((entry) => entry.patch_base64 !== null)
  ) {
    fail("provider scope capture has mixed patch availability");
  }
  const localFiles = await normalizedLocalFileEntries(range);
  if (
    !jsonEqual(fileEntryMetadata(captureFiles), fileEntryMetadata(localFiles))
  ) {
    fail("provider/local file evidence mismatch");
  }
  const providerFiles = captureFiles.map((entry) =>
    providerEvidenceEntry(entry),
  );
  const unavailableOnly =
    providerFiles.length > 0 && providerFiles.every(isUnavailablePatchEntry);
  const emptyFiles = providerFiles.length === 0;
  const projectedLocalFiles = unavailableOnly
    ? localFiles.map(unavailablePatchProjection)
    : localFiles;
  if (!unavailableOnly) {
    validateProviderPatchEvidence(
      providerFiles,
      projectedLocalFiles,
      localFiles,
    );
  }
  const providerDiff = objectField(capture, "provider_diff");
  const providerDiffBytes = strictBase64Bytes(
    stringField(providerDiff, "content_base64"),
    "provider diff bytes are invalid",
  );
  const providerDiffDigest = createHash("sha256")
    .update(providerDiffBytes)
    .digest("hex");
  const localDiffDigest = await canonicalGitDiffSha256(range);
  const providerDiffDialect = stringField(providerDiff, "dialect");
  if (
    providerDiffDigest !== localDiffDigest &&
    (!unavailableOnly || providerDiffDialect !== GITHUB_PROVIDER_DIFF_DIALECT)
  ) {
    fail("provider/local diff digest mismatch");
  }
  if (
    providerDiffDigest === localDiffDigest &&
    providerDiffDialect !== CANONICAL_GIT_DIFF_DIALECT &&
    (!(unavailableOnly || emptyFiles) ||
      providerDiffDialect !== GITHUB_PROVIDER_DIFF_DIALECT)
  ) {
    fail("provider/local diff digest mismatch");
  }
  return {
    schema: PROVIDER_EVIDENCE_SCHEMA,
    provider: "github",
    repository: stringField(capture, "repository"),
    pr_number: capture.pr_number,
    baseRefOid,
    headRefOid: headSha,
    provider_pr_diff_base_sha: providerPrDiffBase,
    local_review_head_sha: headSha,
    full_pr_diff_range: range,
    evidence_complete: true,
    digest_provenance: {
      schema: DIGEST_PROVENANCE_SCHEMA,
      provider_diff: providerDiffDialect,
      local_diff: CANONICAL_GIT_DIFF_DIALECT,
      provider_patches: CANONICAL_GIT_DIFF_DIALECT,
      local_patches: CANONICAL_GIT_DIFF_DIALECT,
    },
    provider_files: providerFiles,
    local_files: projectedLocalFiles,
    provider_diff_sha256: providerDiffDigest,
    local_diff_sha256: localDiffDigest,
  };
}

function unavailablePatchProjection(entry: JsonObject): JsonObject {
  return { ...entry, patch_available: false, patch_sha256: null };
}

function parseCommonArgs(args: readonly string[]): ReviewArtifactOptions {
  const options: ReviewArtifactOptions = {
    ...EMPTY_OPTIONS,
    providedFlags: [],
  };
  let index = 0;
  while (index < args.length) {
    const flag = args[index];
    if (flag === "--emit-gate-result") {
      options.emitGateResult = true;
      options.providedFlags.push(flag);
      index += 1;
      continue;
    }
    const value = args[index + 1];
    if (value === undefined || value.length === 0) {
      throw new ReviewArtifactsError(`${flag} is required`);
    }
    options.providedFlags.push(flag);
    switch (flag) {
      case "--surface":
        options.surface = value;
        break;
      case "--head-sha":
        options.headSha = value;
        break;
      case "--base-ref":
        options.baseRef = value;
        break;
      case "--scope-decision-file":
        options.scopeDecision = value;
        break;
      case "--provider-scope-evidence-file":
        options.providerScopeEvidenceFile = value;
        break;
      case "--expected-schema":
        options.expectedSchema = value;
        break;
      case "--expected-prior-context-kind":
        options.priorContextKind = value;
        break;
      case "--expected-prior-context-path":
        options.priorContextPath = value;
        break;
      case "--governed-path-pattern":
        options.governedPathPattern = value;
        break;
      case "--configured-path-pattern":
        options.configuredPathPattern = value;
        break;
      case "--max-narrow-changed-files":
        options.maxNarrowChangedFiles = value;
        break;
      case "--allow-ambiguous-full-escalation":
        options.allowAmbiguousFull = value;
        break;
      case "--prior-threads-file":
        options.priorThreads = value;
        break;
      case "--provider":
        options.provider = value;
        break;
      case "--findings-file":
        options.findingsFile = value;
        break;
      case "--review-body-file":
        options.reviewBodyFile = value;
        break;
      case "--review-event":
        options.reviewEvent = value;
        break;
      case "--review-payload-file":
        options.reviewPayloadFile = value;
        break;
      case "--approval-summary-file":
        options.approvalSummaryFile = value;
        break;
      case "--risk-signals-file":
        options.riskSignalsFile = value;
        break;
      case "--expected-findings-file":
        options.expectedFindingsFile = value;
        break;
      case "--expected-scope-decision-file":
        options.expectedScopeDecisionFile = value;
        break;
      case "--expected-reviewed-range":
        options.expectedReviewedRange = value;
        break;
      default:
        throw new ReviewArtifactsError(
          `unknown review-artifacts argument: ${flag}`,
        );
    }
    index += 2;
  }
  return options;
}

async function validateScopeDecision(
  options: ReviewArtifactOptions,
): Promise<JsonObject> {
  await requireRepoRoot();
  requireScopeFlags(options);
  await validateHeadShaCommit(options.headSha);
  validatePattern("--governed-path-pattern", options.governedPathPattern);
  validatePattern("--configured-path-pattern", options.configuredPathPattern);
  await assertReadableFile("--scope-decision-file", options.scopeDecision);
  validateSuffix(
    "--scope-decision-file",
    options.scopeDecision,
    "-scope-decision.json",
  );

  const scope = await readSingleJsonObject(
    options.scopeDecision,
    "scope decision JSON validation failed",
  );
  validateScopeShape(scope, options.expectedSchema);

  const artifactSurface = stringField(scope, "surface");
  if (artifactSurface !== options.surface) {
    fail("scope decision surface mismatch");
  }
  const artifactHead = stringField(scope, "head_sha");
  if (artifactHead !== options.headSha) {
    fail("scope decision head mismatch");
  }

  const mode = stringField(scope, "mode");
  const fullRange = stringField(scope, "full_range");
  const selectedRange = stringField(scope, "selected_range");
  const candidateRange = stringField(scope, "candidate_narrow_range");
  const lastReviewed = nullableStringField(scope, "last_reviewed_sha") ?? "";
  const isNarrow = booleanField(scope, "is_followup_narrow");
  const escalationReasons = stringArrayField(scope, "escalation_reasons");
  const mechanicalFacts = objectField(scope, "mechanical_facts");
  const semanticDecision = objectField(scope, "semantic_decision");
  const mechanicalEscalate = booleanField(
    mechanicalFacts,
    "mechanical_escalate_full",
  );
  const artifactFollowupUsable = booleanField(
    mechanicalFacts,
    "followup_sha_usable",
  );
  const artifactMechanicalReason = stringField(
    mechanicalFacts,
    "mechanical_escalation_reason",
  );
  const changedCount = numberField(mechanicalFacts, "changed_file_count");
  const semanticChecked = booleanField(semanticDecision, "checked");
  const semanticAmbiguous = booleanField(semanticDecision, "ambiguous");
  const providerEvidence =
    options.surface === "pr-review"
      ? await validatePrReviewProviderEvidence(scope, options)
      : null;

  const scopeReasonCodes =
    options.surface === "branch-review" ? branchScopeReasonCodes(scope) : [];

  rejectUnknownEscalationReasons(escalationReasons);
  if (!semanticChecked) {
    fail("semantic decision must be checked");
  }

  if (options.surface === "pr-review") {
    if (providerEvidence === null) {
      fail("provider evidence is required for pr-review");
    }
    const providerDiffBase = stringField(
      providerEvidence,
      "provider_pr_diff_base_sha",
    );
    const providerHead = stringField(providerEvidence, "headRefOid");
    const expectedFullRange = `${providerDiffBase}..${providerHead}`;
    if (fullRange !== expectedFullRange) {
      fail("full range must use provider PR diff base");
    }
  } else {
    const fullRangeBase = fullRange.endsWith("...HEAD")
      ? fullRange.slice(0, -"...HEAD".length)
      : "";
    if (fullRangeBase.length === 0) {
      fail("full range must end at HEAD");
    }
    if (
      fullRangeBase.startsWith("-") ||
      fullRangeBase.includes("..") ||
      /\s/u.test(fullRangeBase)
    ) {
      fail("full range base ref is invalid");
    }
    if (!(await gitRefExists(`${fullRangeBase}^{commit}`))) {
      fail("base ref does not resolve");
    }
  }
  if (options.baseRef.length > 0) {
    if (
      options.surface !== "pr-review" &&
      !(await gitRefExists(`${options.baseRef}^{commit}`))
    ) {
      fail("base ref does not resolve");
    }
    if (
      options.surface !== "pr-review" &&
      fullRange !== `${options.baseRef}...HEAD`
    ) {
      fail("full range does not match caller base ref");
    }
  }

  const fullExecRange = gitExecutionRange(fullRange, options.headSha);
  await requireRangeExistsForSurface(options.surface, fullExecRange);

  let followupUsable = false;
  const lastReviewedExists =
    lastReviewed.length > 0 &&
    (options.surface === "pr-review"
      ? await providerBoundGitRefExists(`${lastReviewed}^{commit}`)
      : await gitRefExists(`${lastReviewed}^{commit}`));
  if (
    lastReviewedExists &&
    (options.surface === "pr-review"
      ? await providerBoundGitMergeBaseIsAncestor(lastReviewed, options.headSha)
      : await gitMergeBaseIsAncestor(lastReviewed, options.headSha))
  ) {
    followupUsable = true;
  }
  if (artifactFollowupUsable !== followupUsable) {
    fail("follow-up usability does not match git");
  }

  if (isNarrow) {
    if (mode !== "follow-up") {
      fail("narrow scope requires follow-up mode");
    }
    if (lastReviewed.length === 0) {
      fail("narrow scope requires last_reviewed_sha");
    }
    if (!followupUsable) {
      fail("narrow scope requires usable follow-up sha");
    }
    const expectedRange = `${lastReviewed}..HEAD`;
    if (selectedRange !== expectedRange || candidateRange !== expectedRange) {
      fail("narrow scope must use last-reviewed-sha..HEAD");
    }
    if (mechanicalEscalate) {
      fail("narrow scope cannot claim full escalation");
    }
    if (escalationReasons.length !== 0) {
      fail("narrow scope cannot contain escalation reasons");
    }
  } else {
    if (selectedRange !== fullRange) {
      fail("full escalation selected_range must equal full_range");
    }
    if (lastReviewed.length === 0) {
      if (mode !== "initial") {
        fail("full baseline requires initial mode");
      }
      if (candidateRange !== fullRange) {
        fail("initial candidate_narrow_range must equal full_range");
      }
      await requireRangeExistsForSurface(
        options.surface,
        gitExecutionRange(candidateRange, options.headSha),
      );
      if (!reasonPresent(escalationReasons, "not-followup")) {
        fail("not-followup escalation reason missing");
      }
      if (
        escalationReasons.some(
          (reason) =>
            reason !== "not-followup" &&
            !INITIAL_FULL_ALLOWED_EXTRA_REASONS.has(reason),
        )
      ) {
        fail("not-followup escalation reason missing");
      }
    } else {
      if (mode !== "follow-up") {
        fail("full follow-up requires follow-up mode");
      }
      if (escalationReasons.length === 0) {
        fail("full follow-up requires escalation reason");
      }
    }
  }

  const selectedExecRange = gitExecutionRange(selectedRange, options.headSha);
  await requireRangeExistsForSurface(options.surface, selectedExecRange);

  if (semanticAmbiguous && isNarrow) {
    fail("ambiguous semantic scope requires full review");
  }
  if (semanticAmbiguous) {
    if (options.allowAmbiguousFull !== "true") {
      fail("ambiguous semantic scope requires explicit allowance");
    }
    if (!reasonPresent(escalationReasons, "ambiguous-classification")) {
      fail("ambiguous-classification escalation reason missing");
    }
  } else if (reasonPresent(escalationReasons, "ambiguous-classification")) {
    fail("ambiguous-classification escalation reason missing");
  }

  const expectedFiles =
    options.surface === "pr-review"
      ? await providerBoundChangedFiles(selectedExecRange)
      : await changedFiles(selectedExecRange);
  const actualFiles = stringArrayField(scope, "changed_files");
  if (!actualFiles.every(isRepoPath)) {
    fail("scope changed files contain invalid path identity");
  }
  actualFiles.sort();
  if (!jsonEqual(expectedFiles, actualFiles)) {
    fail("changed files do not match selected range");
  }

  let expectedCount = expectedFiles.length;
  let countRangeLabel = "selected range";
  if (lastReviewed.length > 0 && followupUsable) {
    const countExecRange = gitExecutionRange(
      `${lastReviewed}..HEAD`,
      options.headSha,
    );
    expectedCount =
      options.surface === "pr-review"
        ? (await providerBoundChangedFiles(countExecRange)).length
        : (await changedFiles(countExecRange)).length;
    countRangeLabel = "candidate range";
  }
  if (changedCount !== expectedCount) {
    fail(`changed file count does not match ${countRangeLabel}`);
  }

  const expectedHints = languageHints(expectedFiles);
  const actualHints = uniqueSorted(stringArrayField(scope, "language_hints"));
  if (!jsonEqual(expectedHints, actualHints)) {
    fail("language hints do not match selected range");
  }

  if (lastReviewed.length > 0) {
    let hasRealFollowupTrigger = false;
    let derivedMechanicalEscalate = false;
    const derivedMechanicalReasons: string[] = [];
    const derivedMechanicalScopeCodes = new Set<string>();

    if (!followupUsable) {
      if (isNarrow) {
        fail("narrow scope requires usable follow-up sha");
      }
      if (candidateRange !== fullRange) {
        fail("unusable follow-up scope must use full range");
      }
      if (!reasonPresent(escalationReasons, "last-reviewed-unusable")) {
        fail("last-reviewed-unusable escalation reason missing");
      }
      for (const stale of [
        "file-count",
        "governance-path",
        "configured-path",
      ]) {
        if (reasonPresent(escalationReasons, stale)) {
          fail(`${stale} escalation reason missing`);
        }
      }
      hasRealFollowupTrigger = true;
      derivedMechanicalEscalate = true;
      derivedMechanicalReasons.push("last-reviewed-unusable");
      derivedMechanicalScopeCodes.add("range_validation");
    }

    if (followupUsable) {
      const expectedCandidateRange = `${lastReviewed}..HEAD`;
      if (
        candidateRange.length > 0 &&
        candidateRange !== expectedCandidateRange
      ) {
        fail("narrow scope must use last-reviewed-sha..HEAD");
      }
      const candidateExecRange = gitExecutionRange(
        expectedCandidateRange,
        options.headSha,
      );
      const candidateFiles =
        options.surface === "pr-review"
          ? await providerBoundChangedFiles(candidateExecRange)
          : await changedFiles(candidateExecRange);
      if (candidateFiles.length > Number(options.maxNarrowChangedFiles)) {
        if (isNarrow) {
          fail("file count requires full review");
        }
        if (!reasonPresent(escalationReasons, "file-count")) {
          fail("file-count escalation reason missing");
        }
        hasRealFollowupTrigger = true;
        derivedMechanicalEscalate = true;
        derivedMechanicalReasons.push("file-count");
        derivedMechanicalScopeCodes.add("file_count");
      } else if (reasonPresent(escalationReasons, "file-count")) {
        fail("file-count escalation reason missing");
      }

      if (anyPathMatches(candidateFiles, options.governedPathPattern)) {
        if (isNarrow) {
          fail("governed path requires full review");
        }
        if (!reasonPresent(escalationReasons, "governance-path")) {
          fail("governance-path escalation reason missing");
        }
        hasRealFollowupTrigger = true;
        derivedMechanicalEscalate = true;
        derivedMechanicalReasons.push("governance-path");
        derivedMechanicalScopeCodes.add("governed_path");
      } else if (reasonPresent(escalationReasons, "governance-path")) {
        fail("governance-path escalation reason missing");
      }

      if (anyPathMatches(candidateFiles, options.configuredPathPattern)) {
        if (isNarrow) {
          fail("configured path requires full review");
        }
        if (!reasonPresent(escalationReasons, "configured-path")) {
          fail("configured-path escalation reason missing");
        }
        hasRealFollowupTrigger = true;
        derivedMechanicalEscalate = true;
        derivedMechanicalReasons.push("configured-path");
        derivedMechanicalScopeCodes.add("governed_path");
      } else if (reasonPresent(escalationReasons, "configured-path")) {
        fail("configured-path escalation reason missing");
      }

      if (reasonPresent(escalationReasons, "last-reviewed-unusable")) {
        fail("last-reviewed-unusable escalation reason missing");
      }
    }

    if (mechanicalEscalate !== derivedMechanicalEscalate) {
      fail("mechanical escalation does not match git");
    }
    const derivedMechanicalReason = derivedMechanicalReasons.join(",");
    if (derivedMechanicalEscalate) {
      if (artifactMechanicalReason !== derivedMechanicalReason) {
        fail("mechanical escalation reason does not match git");
      }
    } else if (artifactMechanicalReason.length > 0) {
      fail("mechanical escalation reason does not match git");
    }

    if (semanticAmbiguous) {
      hasRealFollowupTrigger = true;
    } else if (
      escalationReasons.some((reason) =>
        SEMANTIC_ESCALATION_REASONS.has(reason),
      )
    ) {
      hasRealFollowupTrigger = true;
    }

    if (reasonPresent(escalationReasons, "not-followup")) {
      fail("not-followup escalation reason missing");
    }
    if (!isNarrow && !hasRealFollowupTrigger) {
      fail("full follow-up requires justified escalation");
    }
    if (options.surface === "branch-review") {
      validateBranchScopeReasonConsistency(scopeReasonCodes, {
        isNarrow,
        isInitial: false,
        escalationReasons,
        semanticAmbiguous,
        expectedMechanicalCodes: derivedMechanicalScopeCodes,
      });
    }
  } else if (
    !mechanicalEscalate ||
    artifactMechanicalReason !== "not-followup"
  ) {
    fail("mechanical escalation does not match git");
  } else if (options.surface === "branch-review") {
    validateBranchScopeReasonConsistency(scopeReasonCodes, {
      isNarrow,
      isInitial: true,
      escalationReasons,
      semanticAmbiguous,
      expectedMechanicalCodes: new Set(["range_validation"]),
    });
  }

  const priorContext = objectField(scope, "prior_context");
  const artifactPriorKind = stringField(priorContext, "kind");
  const artifactPriorPath = nullableStringField(priorContext, "path") ?? "null";
  if (
    mode === "initial" &&
    (artifactPriorKind !== "none" || artifactPriorPath !== "null")
  ) {
    fail("initial scope requires no prior context");
  }
  validatePriorContextSurface(artifactPriorKind, options.surface);
  if (artifactPriorKind === "none" && artifactPriorPath !== "null") {
    fail("none prior context requires null path");
  }
  if (artifactPriorKind !== options.priorContextKind) {
    fail("prior context kind mismatch");
  }
  if (artifactPriorPath !== options.priorContextPath) {
    fail("prior context path mismatch");
  }

  return scope;
}

async function validatePriorThreads(
  options: ReviewArtifactOptions,
): Promise<void> {
  await requireRepoRoot();
  requireFlag("--surface", options.surface);
  requireFlag("--prior-threads-file", options.priorThreads);
  requireFlag("--expected-schema", options.expectedSchema);
  requireFlag("--provider", options.provider);
  if (options.surface !== "pr-review") {
    fail("validate-prior-threads requires --surface pr-review");
  }
  if (options.expectedSchema !== "pr-review/prior-threads/v1") {
    fail("--expected-schema must be pr-review/prior-threads/v1");
  }
  if (options.provider !== "github") {
    fail("--provider must be github");
  }
  await validateHeadShaCommit(options.headSha);
  await assertReadableFile("--prior-threads-file", options.priorThreads);
  validateSuffix(
    "--prior-threads-file",
    options.priorThreads,
    "-prior-threads.json",
  );

  const envelope = await readSingleJsonObject(
    options.priorThreads,
    "prior-thread shape validation failed",
  );
  try {
    validatePriorThreadsSchema(envelope, options);
  } catch (err) {
    if (
      err instanceof ReviewArtifactsError &&
      err.message === "runtime validation failed"
    ) {
      fail("prior-thread shape validation failed");
    }
    throw err;
  }
}

async function validatePrReviewProviderEvidence(
  scope: JsonObject,
  options: ReviewArtifactOptions,
): Promise<JsonObject> {
  if (options.providerScopeEvidenceFile.length === 0) {
    fail("--provider-scope-evidence-file is required for pr-review");
  }
  await assertReadableFile(
    "--provider-scope-evidence-file",
    options.providerScopeEvidenceFile,
  );
  validateSuffix(
    "--provider-scope-evidence-file",
    options.providerScopeEvidenceFile,
    "-provider-scope-evidence.json",
  );
  const expectedEvidenceFile = await expectedProviderScopeEvidencePath(
    options.headSha,
  );
  if (options.providerScopeEvidenceFile !== expectedEvidenceFile) {
    fail("provider scope evidence path mismatch");
  }

  const artifacts = objectField(scope, "artifacts");
  const artifactEvidenceFile = stringField(
    artifacts,
    "provider_scope_evidence_file",
  );
  if (artifactEvidenceFile !== options.providerScopeEvidenceFile) {
    fail("provider scope evidence file mismatch");
  }
  const evidenceText = await readFile(
    options.providerScopeEvidenceFile,
    "utf-8",
  );
  const evidenceDigest = createHash("sha256")
    .update(evidenceText)
    .digest("hex");
  if (
    evidenceDigest !== stringField(artifacts, "provider_scope_evidence_sha256")
  ) {
    fail("provider scope evidence digest mismatch");
  }

  const evidence = await readSingleJsonObject(
    options.providerScopeEvidenceFile,
    "provider evidence JSON validation failed",
  );
  validateProviderEvidenceShape(evidence);

  if (
    stringField(evidence, "baseRefOid").length > 0 &&
    !isSha(stringField(evidence, "baseRefOid"))
  ) {
    fail("provider evidence baseRefOid is malformed");
  }
  for (const field of [
    "baseRefOid",
    "headRefOid",
    "provider_pr_diff_base_sha",
    "local_review_head_sha",
  ]) {
    if (!isSha(stringField(evidence, field))) {
      fail(`provider evidence ${field} is malformed`);
    }
  }

  if (stringField(evidence, "provider") !== "github") {
    fail("provider evidence provider must be github");
  }
  if (stringField(evidence, "headRefOid") !== options.headSha) {
    fail("provider evidence head mismatch");
  }
  if (stringField(evidence, "local_review_head_sha") !== options.headSha) {
    fail("provider evidence local head mismatch");
  }
  await assertProviderBoundGitPreflight();
  const currentHead = (await providerBoundGit(["rev-parse", "HEAD"])).trim();
  if (currentHead !== options.headSha) {
    fail("--head-sha must match current repository HEAD");
  }
  const providerBase = stringField(evidence, "baseRefOid");
  const providerDiffBase = stringField(evidence, "provider_pr_diff_base_sha");
  const providerHead = stringField(evidence, "headRefOid");
  if (options.baseRef.length === 0) {
    fail("--base-ref is required for pr-review");
  }
  if (options.baseRef !== providerDiffBase) {
    fail("pr-review base ref must equal provider PR diff base");
  }
  if (
    stringField(evidence, "full_pr_diff_range") !==
    `${providerDiffBase}..${providerHead}`
  ) {
    fail("provider evidence full range mismatch");
  }
  if (!(await providerBoundGitRefExists(`${providerBase}^{commit}`))) {
    fail("provider baseRefOid does not resolve");
  }
  if (!(await providerBoundGitRefExists(`${providerDiffBase}^{commit}`))) {
    fail("provider PR diff base does not resolve");
  }
  if (!(await providerBoundGitRefExists(`${providerHead}^{commit}`))) {
    fail("provider head does not resolve");
  }
  const providerMergeBases = await providerBoundGitMergeBases(
    providerBase,
    providerHead,
  );
  if (
    providerMergeBases.length !== 1 ||
    providerMergeBases[0] !== providerDiffBase ||
    providerDiffBase === providerHead
  ) {
    fail("provider PR diff base must equal single merge base");
  }

  const localRange = `${providerDiffBase}..${providerHead}`;
  await requireProviderBoundRangeExists(localRange);
  const digestProvenance = digestProvenanceField(evidence);
  const expectedLocalFiles = await normalizedLocalFileEntries(localRange);
  const providerFiles = normalizedEvidenceEntries(
    arrayField(evidence, "provider_files"),
  );
  const localFiles = normalizedEvidenceEntries(
    arrayField(evidence, "local_files"),
  );
  validateNoDuplicateFileEntries(providerFiles);
  validateNoDuplicateFileEntries(localFiles);
  const unavailableOnly =
    providerFiles.length > 0 &&
    providerFiles.every(isUnavailablePatchEntry) &&
    localFiles.every(isUnavailablePatchEntry);
  const emptyFiles = providerFiles.length === 0 && localFiles.length === 0;
  const availableOnly =
    providerFiles.length > 0 &&
    providerFiles.every(isAvailablePatchEntry) &&
    localFiles.every(isAvailablePatchEntry);
  if (providerFiles.length > 0 && !availableOnly && !unavailableOnly) {
    fail("provider/local patch evidence mismatch");
  }
  if (
    !jsonEqual(fileEntryMetadata(providerFiles), fileEntryMetadata(localFiles))
  ) {
    fail("provider/local file evidence mismatch");
  }
  if (
    !jsonEqual(
      fileEntryMetadata(localFiles),
      fileEntryMetadata(expectedLocalFiles),
    )
  ) {
    fail("local provider evidence does not match git");
  }
  if (!unavailableOnly) {
    validateProviderPatchEvidence(
      providerFiles,
      localFiles,
      expectedLocalFiles,
    );
  }

  const localDiffDigest = await canonicalGitDiffSha256(localRange);
  if (stringField(evidence, "local_diff_sha256") !== localDiffDigest) {
    fail("local diff digest does not match git");
  }
  if (
    stringField(digestProvenance, "local_diff") !== CANONICAL_GIT_DIFF_DIALECT
  ) {
    fail("provider evidence schema mismatch");
  }
  validatePatchDigestProvenance(digestProvenance);
  if (
    stringField(evidence, "provider_diff_sha256") !==
    stringField(evidence, "local_diff_sha256")
  ) {
    if (
      !unavailableOnly ||
      stringField(digestProvenance, "provider_diff") !==
        GITHUB_PROVIDER_DIFF_DIALECT
    ) {
      fail("provider/local diff digest mismatch");
    }
  } else if (!hasCompatibleFullDiffProvenance(digestProvenance)) {
    if (
      !(unavailableOnly || emptyFiles) ||
      stringField(digestProvenance, "provider_diff") !==
        GITHUB_PROVIDER_DIFF_DIALECT
    ) {
      fail("provider/local diff digest mismatch");
    }
  }

  return evidence;
}

function digestProvenanceField(evidence: JsonObject): JsonObject {
  return objectField(evidence, "digest_provenance");
}

function hasCompatibleFullDiffProvenance(provenance: JsonObject): boolean {
  return (
    stringField(provenance, "provider_diff") === CANONICAL_GIT_DIFF_DIALECT &&
    stringField(provenance, "local_diff") === CANONICAL_GIT_DIFF_DIALECT
  );
}

function validatePatchDigestProvenance(provenance: JsonObject): void {
  if (
    stringField(provenance, "provider_patches") !==
      CANONICAL_GIT_DIFF_DIALECT ||
    stringField(provenance, "local_patches") !== CANONICAL_GIT_DIFF_DIALECT
  ) {
    fail("provider/local patch evidence mismatch");
  }
}

function isDigestProvenance(value: unknown): value is JsonObject {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const provenance = value as JsonObject;
  const validFullDiffDialects = new Set([
    CANONICAL_GIT_DIFF_DIALECT,
    GITHUB_PROVIDER_DIFF_DIALECT,
  ]);
  return (
    hasExactKeys(provenance, [
      "schema",
      "provider_diff",
      "local_diff",
      "provider_patches",
      "local_patches",
    ]) &&
    stringField(provenance, "schema") === DIGEST_PROVENANCE_SCHEMA &&
    validFullDiffDialects.has(stringField(provenance, "provider_diff")) &&
    stringField(provenance, "local_diff") === CANONICAL_GIT_DIFF_DIALECT &&
    stringField(provenance, "provider_patches") ===
      CANONICAL_GIT_DIFF_DIALECT &&
    stringField(provenance, "local_patches") === CANONICAL_GIT_DIFF_DIALECT
  );
}

function validateProviderEvidenceShape(evidence: JsonObject): void {
  try {
    if (
      !hasExactKeys(evidence, [
        "schema",
        "provider",
        "repository",
        "pr_number",
        "baseRefOid",
        "headRefOid",
        "provider_pr_diff_base_sha",
        "local_review_head_sha",
        "full_pr_diff_range",
        "evidence_complete",
        "digest_provenance",
        "provider_files",
        "local_files",
        "provider_diff_sha256",
        "local_diff_sha256",
      ]) ||
      stringField(evidence, "schema") !== PROVIDER_EVIDENCE_SCHEMA ||
      stringField(evidence, "provider") !== "github" ||
      stringField(evidence, "repository").trim().length === 0 ||
      !isPositiveInteger(evidence.pr_number) ||
      evidence.evidence_complete !== true ||
      !isDigestProvenance(evidence.digest_provenance) ||
      !Array.isArray(evidence.provider_files) ||
      !Array.isArray(evidence.local_files) ||
      !isSha256(stringField(evidence, "provider_diff_sha256")) ||
      !isSha256(stringField(evidence, "local_diff_sha256"))
    ) {
      fail("provider evidence schema mismatch");
    }
    for (const entry of [
      ...arrayField(evidence, "provider_files"),
      ...arrayField(evidence, "local_files"),
    ]) {
      if (!isProviderFileEntry(entry)) {
        fail("provider evidence schema mismatch");
      }
    }
  } catch (err) {
    if (
      err instanceof ReviewArtifactsError &&
      err.message === "runtime validation failed"
    ) {
      fail("provider evidence schema mismatch");
    }
    throw err;
  }
}

function isProviderFileEntry(entry: unknown): entry is JsonObject {
  if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
    return false;
  }
  const file = entry as JsonObject;
  return (
    hasExactKeys(file, [
      "path",
      "status",
      "previous_path",
      "additions",
      "deletions",
      "changes",
      "patch_sha256",
      "patch_available",
    ]) &&
    isRepoPath(stringField(file, "path")) &&
    ["added", "modified", "removed", "renamed"].includes(
      stringField(file, "status"),
    ) &&
    (file.previous_path === null ||
      isRepoPath(stringField(file, "previous_path"))) &&
    isNonNegativeInteger(file.additions) &&
    isNonNegativeInteger(file.deletions) &&
    isNonNegativeInteger(file.changes) &&
    numberField(file, "changes") ===
      numberField(file, "additions") + numberField(file, "deletions") &&
    typeof file.patch_available === "boolean" &&
    ((file.patch_available === true &&
      isSha256(stringField(file, "patch_sha256"))) ||
      (file.patch_available === false && file.patch_sha256 === null))
  );
}

function validateProviderScopeCaptureShape(capture: JsonObject): void {
  if (
    !hasExactKeys(capture, [
      "schema",
      "provider",
      "repository",
      "pr_number",
      "baseRefOid",
      "headRefOid",
      "evidence_complete",
      "provider_files",
      "provider_diff",
    ]) ||
    stringField(capture, "schema") !== PROVIDER_SCOPE_CAPTURE_SCHEMA ||
    stringField(capture, "provider") !== "github" ||
    !isRepository(stringField(capture, "repository")) ||
    !isPositiveInteger(capture.pr_number) ||
    !isSha(stringField(capture, "baseRefOid")) ||
    !isSha(stringField(capture, "headRefOid")) ||
    capture.evidence_complete !== true ||
    !Array.isArray(capture.provider_files) ||
    !isProviderScopeCaptureDiff(capture.provider_diff)
  ) {
    fail("provider scope capture schema mismatch");
  }
  for (const entry of arrayField(capture, "provider_files")) {
    if (!isProviderScopeCaptureFileEntry(entry)) {
      fail("provider scope capture schema mismatch");
    }
  }
}

function isRepository(value: string): boolean {
  return /^[^/\s]+\/[^/\s]+$/u.test(value);
}

function isProviderScopeCaptureDiff(value: unknown): value is JsonObject {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const diff = value as JsonObject;
  return (
    hasExactKeys(diff, ["dialect", "content_base64"]) &&
    [CANONICAL_GIT_DIFF_DIALECT, GITHUB_PROVIDER_DIFF_DIALECT].includes(
      stringField(diff, "dialect"),
    ) &&
    isStrictBase64(stringField(diff, "content_base64"))
  );
}

function isProviderScopeCaptureFileEntry(value: unknown): value is JsonObject {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const entry = value as JsonObject;
  const status = stringField(entry, "status");
  return (
    hasExactKeys(entry, [
      "path",
      "status",
      "previous_path",
      "additions",
      "deletions",
      "changes",
      "patch_base64",
    ]) &&
    isRepoPath(stringField(entry, "path")) &&
    ["added", "modified", "removed", "renamed"].includes(status) &&
    ((status === "renamed" &&
      typeof entry.previous_path === "string" &&
      isRepoPath(entry.previous_path)) ||
      (status !== "renamed" && entry.previous_path === null)) &&
    isNonNegativeInteger(entry.additions) &&
    isNonNegativeInteger(entry.deletions) &&
    isNonNegativeInteger(entry.changes) &&
    numberField(entry, "changes") ===
      numberField(entry, "additions") + numberField(entry, "deletions") &&
    (entry.patch_base64 === null ||
      (typeof entry.patch_base64 === "string" &&
        isStrictBase64(entry.patch_base64)))
  );
}

function isStrictBase64(value: string): boolean {
  if (value.length % 4 !== 0) {
    return false;
  }
  if (
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(
      value,
    )
  ) {
    return false;
  }
  return Buffer.from(value, "base64").toString("base64") === value;
}

function strictBase64Bytes(value: string, failure: string): Buffer {
  if (!isStrictBase64(value)) {
    fail(failure);
  }
  return Buffer.from(value, "base64");
}

function normalizedCaptureEntries(entries: readonly unknown[]): JsonObject[] {
  return entries
    .map((entry) => entry as JsonObject)
    .sort(compareCaptureFileEntries);
}

function compareCaptureFileEntries(
  left: JsonObject,
  right: JsonObject,
): number {
  return captureFileEntryKey(left).localeCompare(captureFileEntryKey(right));
}

function captureFileEntryKey(entry: JsonObject): string {
  return fileEntryKeyFromParts({
    path: stringField(entry, "path"),
    previousPath: nullableStringField(entry, "previous_path"),
    status: stringField(entry, "status"),
  });
}

function validateNoDuplicateCaptureFileEntries(
  entries: readonly JsonObject[],
): void {
  const seen = new Set<string>();
  for (const entry of entries) {
    const key = captureFileEntryKey(entry);
    if (seen.has(key)) {
      fail("provider scope capture contains duplicate file entries");
    }
    seen.add(key);
  }
}

function providerEvidenceEntry(captureEntry: JsonObject): JsonObject {
  const patchBase64 = captureEntry.patch_base64;
  return {
    path: stringField(captureEntry, "path"),
    status: stringField(captureEntry, "status"),
    previous_path: nullableStringField(captureEntry, "previous_path"),
    additions: numberField(captureEntry, "additions"),
    deletions: numberField(captureEntry, "deletions"),
    changes: numberField(captureEntry, "changes"),
    patch_sha256:
      patchBase64 === null
        ? null
        : createHash("sha256")
            .update(
              strictBase64Bytes(
                stringField(captureEntry, "patch_base64"),
                "provider patch bytes are invalid",
              ),
            )
            .digest("hex"),
    patch_available: patchBase64 !== null,
  };
}

function normalizedEvidenceEntries(entries: readonly unknown[]): JsonObject[] {
  return entries.map((entry) => entry as JsonObject).sort(compareFileEntries);
}

function fileEntryMetadata(entries: readonly JsonObject[]): JsonObject[] {
  return entries.map((entry) => ({
    path: stringField(entry, "path"),
    status: stringField(entry, "status"),
    previous_path: nullableStringField(entry, "previous_path"),
    additions: numberField(entry, "additions"),
    deletions: numberField(entry, "deletions"),
    changes: numberField(entry, "changes"),
  }));
}

function validateProviderPatchEvidence(
  providerFiles: readonly JsonObject[],
  localFiles: readonly JsonObject[],
  expectedLocalFiles: readonly JsonObject[],
): void {
  for (let index = 0; index < providerFiles.length; index += 1) {
    const providerFile = providerFiles[index] as JsonObject;
    const localFile = localFiles[index] as JsonObject;
    const expectedLocalFile = expectedLocalFiles[index] as JsonObject;
    const providerPatchAvailable = booleanField(
      providerFile,
      "patch_available",
    );
    const localPatchAvailable = booleanField(localFile, "patch_available");

    if (providerPatchAvailable !== localPatchAvailable) {
      fail("provider/local patch evidence mismatch");
    }

    if (providerPatchAvailable) {
      if (!booleanField(expectedLocalFile, "patch_available")) {
        fail("provider/local patch evidence mismatch");
      }
      if (
        stringField(providerFile, "patch_sha256") !==
          stringField(localFile, "patch_sha256") ||
        stringField(localFile, "patch_sha256") !==
          stringField(expectedLocalFile, "patch_sha256")
      ) {
        fail("provider/local patch evidence mismatch");
      }
    } else if (
      !isUnavailablePatchEntry(providerFile) ||
      !isUnavailablePatchEntry(localFile)
    ) {
      fail("provider/local patch evidence mismatch");
    }
  }
}

function isUnavailablePatchEntry(entry: JsonObject): boolean {
  return !booleanField(entry, "patch_available") && entry.patch_sha256 === null;
}

function isAvailablePatchEntry(entry: JsonObject): boolean {
  return booleanField(entry, "patch_available") && entry.patch_sha256 !== null;
}

function validateNoDuplicateFileEntries(entries: readonly JsonObject[]): void {
  const seen = new Set<string>();
  for (const entry of entries) {
    const key = fileEntryKey(entry);
    if (seen.has(key)) {
      fail("provider evidence contains duplicate file entries");
    }
    seen.add(key);
  }
}

function compareFileEntries(left: JsonObject, right: JsonObject): number {
  return fileEntryKey(left).localeCompare(fileEntryKey(right));
}

function fileEntryKey(entry: JsonObject): string {
  return fileEntryKeyFromParts({
    path: stringField(entry, "path"),
    previousPath: nullableStringField(entry, "previous_path"),
    status: stringField(entry, "status"),
  });
}

function fileEntryKeyFromParts(entry: {
  path: string;
  previousPath: string | null;
  status: string;
}): string {
  return `${gitPathPairKey(entry)}\0${entry.status}`;
}

async function normalizedLocalFileEntries(
  range: string,
): Promise<JsonObject[]> {
  const statusEntries = await gitDiffNameStatus(range);
  const numstats = await gitDiffNumstats(range);
  const entries: JsonObject[] = [];
  for (const statusEntry of statusEntries) {
    const pathspecs =
      statusEntry.previousPath === null
        ? [statusEntry.path]
        : [statusEntry.previousPath, statusEntry.path];
    const numstat = numstats.get(gitPathPairKey(statusEntry));
    if (numstat === undefined) {
      fail("local diff numstat is unavailable");
    }
    const patchAvailable = numstat.patchAvailable;
    const patchSha256 = patchAvailable
      ? await canonicalGitDiffSha256(range, pathspecs)
      : null;
    entries.push({
      path: statusEntry.path,
      status: statusEntry.status,
      previous_path: statusEntry.previousPath,
      additions: numstat.additions,
      deletions: numstat.deletions,
      changes: numstat.additions + numstat.deletions,
      patch_sha256: patchSha256,
      patch_available: patchAvailable,
    });
  }
  return entries.sort(compareFileEntries);
}

async function gitDiffNameStatus(
  range: string,
): Promise<
  Array<{ path: string; previousPath: string | null; status: string }>
> {
  return parseGitNameStatusZ(
    await canonicalGitDiffMetadataRaw(["--name-status", "-z", range]),
  );
}

async function canonicalGitDiffMetadataRaw(
  args: readonly string[],
): Promise<Buffer> {
  return canonicalGitDiffRawWithArgs(args, { patch: false });
}

async function canonicalGitDiffRaw(
  range: string,
  pathspecs: readonly string[] = [],
): Promise<Buffer> {
  return canonicalGitDiffRawWithArgs(
    [range, ...(pathspecs.length > 0 ? ["--", ...pathspecs] : [])],
    { patch: true, literalPathspecs: pathspecs.length > 0 },
  );
}

async function canonicalGitDiffSha256(
  range: string,
  pathspecs: readonly string[] = [],
): Promise<string> {
  return canonicalGitDiffSha256WithArgs(
    [range, ...(pathspecs.length > 0 ? ["--", ...pathspecs] : [])],
    { patch: true, literalPathspecs: pathspecs.length > 0 },
  );
}

async function canonicalGitDiffRawWithArgs(
  args: readonly string[],
  options: { patch: boolean; literalPathspecs?: boolean },
): Promise<Buffer> {
  return canonicalGitDiffOutputWithArgs(args, options, "raw");
}

async function canonicalGitDiffSha256WithArgs(
  args: readonly string[],
  options: { patch: boolean; literalPathspecs: boolean },
): Promise<string> {
  return canonicalGitDiffOutputWithArgs(args, options, "sha256");
}

async function canonicalGitDiffOutputWithArgs<T extends "raw" | "sha256">(
  args: readonly string[],
  options: { patch: boolean; literalPathspecs?: boolean },
  output: T,
): Promise<T extends "raw" ? Buffer : string> {
  await assertProviderBoundGitPreflight();
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "devcanon-git-diff-"));
  const orderFile = path.join(tempDir, "orderfile");
  const attributesFile = path.join(tempDir, "attributes");
  const globalConfigFile = path.join(tempDir, "global-config");
  await writeFile(orderFile, "");
  await writeFile(attributesFile, "");
  await writeFile(globalConfigFile, "");
  try {
    const patchArgs = options.patch
      ? ["--unified=3", "--inter-hunk-context=0"]
      : [];
    const gitArgs = [
      ...(options.literalPathspecs === true ? ["--literal-pathspecs"] : []),
      ...canonicalGitConfigArgs(orderFile, attributesFile),
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--no-color",
      "--src-prefix=a/",
      "--dst-prefix=b/",
      "--find-renames",
      "--diff-algorithm=myers",
      ...patchArgs,
      ...args,
    ];
    const providerArgs = providerBoundGitArgs(gitArgs);
    if (output === "sha256") {
      const { stdoutSha256 } = await runGitStdoutSha256(providerArgs, {
        cwd: process.cwd(),
        env: canonicalGitEnv(globalConfigFile),
      });
      return stdoutSha256 as T extends "raw" ? Buffer : string;
    }
    const { stdout } = await runGitRaw(providerArgs, {
      cwd: process.cwd(),
      env: canonicalGitEnv(globalConfigFile),
    });
    return stdout as T extends "raw" ? Buffer : string;
  } catch {
    fail("git command failed");
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

function canonicalGitConfigArgs(
  orderFile: string,
  attributesFile: string,
): string[] {
  return [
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
  ];
}

function canonicalGitEnv(globalConfigFile: string): NodeJS.ProcessEnv {
  return providerBoundGitEnv(globalConfigFile);
}

async function providerBoundGit(args: readonly string[]): Promise<string> {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "devcanon-git-read-"));
  const globalConfigFile = path.join(tempDir, "global-config");
  await writeFile(globalConfigFile, "");
  try {
    const { stdout } = await runGit(providerBoundGitArgs(args), {
      cwd: process.cwd(),
      env: providerBoundGitEnv(globalConfigFile),
    });
    return stdout;
  } catch {
    fail("git command failed");
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

async function providerBoundGitStatus(
  args: readonly string[],
): Promise<number> {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "devcanon-git-status-"));
  const globalConfigFile = path.join(tempDir, "global-config");
  await writeFile(globalConfigFile, "");
  try {
    return await runGitStatus(providerBoundGitArgs(args), {
      cwd: process.cwd(),
      env: providerBoundGitEnv(globalConfigFile),
    });
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

async function providerBoundGitRefExists(ref: string): Promise<boolean> {
  return (await providerBoundGitStatus(["cat-file", "-e", ref])) === 0;
}

async function providerBoundGitMergeBases(
  base: string,
  head: string,
): Promise<string[]> {
  try {
    const stdout = await providerBoundGit(["merge-base", "--all", base, head]);
    return stdout.trim().split("\n").filter(Boolean);
  } catch (err) {
    if (err instanceof ReviewArtifactsError) {
      fail("provider PR diff base must equal single merge base");
    }
    throw err;
  }
}

async function providerBoundGitMergeBaseIsAncestor(
  ancestor: string,
  descendant: string,
): Promise<boolean> {
  return (
    (await providerBoundGitStatus([
      "merge-base",
      "--is-ancestor",
      ancestor,
      descendant,
    ])) === 0
  );
}

async function requireProviderBoundRangeExists(range: string): Promise<void> {
  if ((await providerBoundGitStatus(["diff", "--quiet", range])) > 1) {
    fail("review range does not resolve");
  }
}

async function assertProviderBoundGitPreflight(): Promise<void> {
  await assertNoObjectGraphOverrides();
  await assertNoAmbientInfoAttributes();
  await assertNoLocalDiffDriverConfig();
}

async function assertNoAmbientInfoAttributes(): Promise<void> {
  const gitPathInfoAttributes = await providerBoundGit([
    "rev-parse",
    "--git-path",
    "info/attributes",
  ]);
  const gitCommonDir = await providerBoundGit([
    "rev-parse",
    "--git-common-dir",
  ]);
  const infoAttributePaths = new Set([
    resolveGitPath(gitPathInfoAttributes.trim()),
    path.join(resolveGitPath(gitCommonDir.trim()), "info", "attributes"),
  ]);
  for (const infoAttributes of infoAttributePaths) {
    await assertEmptyOrMissingInfoAttributes(infoAttributes);
  }
}

async function assertNoObjectGraphOverrides(): Promise<void> {
  const gitReplacePath = await providerBoundGit([
    "rev-parse",
    "--git-path",
    "refs/replace",
  ]);
  const gitPackedRefsPath = await providerBoundGit([
    "rev-parse",
    "--git-path",
    "packed-refs",
  ]);
  const gitGraftsPath = await providerBoundGit([
    "rev-parse",
    "--git-path",
    "info/grafts",
  ]);
  const gitCommonDir = await providerBoundGit([
    "rev-parse",
    "--git-common-dir",
  ]);
  const graftPaths = new Set([
    resolveGitPath(gitGraftsPath.trim()),
    path.join(resolveGitPath(gitCommonDir.trim()), "info", "grafts"),
  ]);
  await assertNoLooseReplaceRefs(resolveGitPath(gitReplacePath.trim()));
  await assertNoPackedReplaceRefs(resolveGitPath(gitPackedRefsPath.trim()));
  for (const graftPath of graftPaths) {
    await assertEmptyOrMissingObjectGraphFile(graftPath);
  }
}

async function assertNoLooseReplaceRefs(
  replaceRefsPath: string,
): Promise<void> {
  try {
    const replaceStat = await stat(replaceRefsPath);
    if (!replaceStat.isDirectory()) {
      return;
    }
    const entries = await readdir(replaceRefsPath);
    if (entries.length > 0) {
      fail(OBJECT_GRAPH_HARDENING_FAILURE);
    }
  } catch (err) {
    if (err instanceof ReviewArtifactsError) {
      throw err;
    }
    if (!isNodeErrorCode(err, "ENOENT")) {
      fail(OBJECT_GRAPH_HARDENING_FAILURE);
    }
  }
}

async function assertNoPackedReplaceRefs(
  packedRefsPath: string,
): Promise<void> {
  try {
    const packedRefs = await readFile(packedRefsPath, "utf8");
    if (
      packedRefs
        .split("\n")
        .some((line) => /^\S+\s+refs\/replace\//u.test(line))
    ) {
      fail(OBJECT_GRAPH_HARDENING_FAILURE);
    }
  } catch (err) {
    if (err instanceof ReviewArtifactsError) {
      throw err;
    }
    if (!isNodeErrorCode(err, "ENOENT")) {
      fail(OBJECT_GRAPH_HARDENING_FAILURE);
    }
  }
}

async function assertEmptyOrMissingObjectGraphFile(
  filePath: string,
): Promise<void> {
  try {
    const graphStat = await stat(filePath);
    if (graphStat.size > 0) {
      fail(OBJECT_GRAPH_HARDENING_FAILURE);
    }
  } catch (err) {
    if (err instanceof ReviewArtifactsError) {
      throw err;
    }
    if (!isNodeErrorCode(err, "ENOENT")) {
      fail(OBJECT_GRAPH_HARDENING_FAILURE);
    }
  }
}

async function assertNoLocalDiffDriverConfig(): Promise<void> {
  const localDiffConfig = await gitConfigEntries([
    "config",
    "--local",
    "--includes",
    "--get-regexp",
    "^diff\\.",
  ]);
  const worktreeDiffConfig = await gitConfigEntries([
    "config",
    "--worktree",
    "--includes",
    "--get-regexp",
    "^diff\\.",
  ]);
  if (
    [...localDiffConfig, ...worktreeDiffConfig].some(isUnsafeDiffConfigEntry)
  ) {
    fail(LOCAL_INTERPRETATION_HARDENING_FAILURE);
  }
}

const CANONICALLY_NEUTRALIZED_DIFF_CONFIG_KEYS = new Set([
  "diff.abbrev",
  "diff.algorithm",
  "diff.color",
  "diff.context",
  "diff.dstprefix",
  "diff.indentheuristic",
  "diff.interhunkcontext",
  "diff.mnemonicprefix",
  "diff.noprefix",
  "diff.orderfile",
  "diff.relative",
  "diff.renamelimit",
  "diff.renames",
  "diff.srcprefix",
  "diff.suppressblankempty",
]);

function isUnsafeDiffConfigEntry(entry: string): boolean {
  const key = entry.split(/\s/u, 1)[0]?.toLowerCase() ?? "";
  return (
    key.startsWith("diff.") &&
    !CANONICALLY_NEUTRALIZED_DIFF_CONFIG_KEYS.has(key)
  );
}

async function gitConfigEntries(args: readonly string[]): Promise<string[]> {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "devcanon-git-config-"));
  const globalConfigFile = path.join(tempDir, "global-config");
  await writeFile(globalConfigFile, "");
  try {
    const { stdout } = await runGit(providerBoundGitArgs(args), {
      cwd: process.cwd(),
      env: providerBoundGitEnv(globalConfigFile),
    });
    return stdout.trim().split("\n").filter(Boolean);
  } catch (err) {
    if (
      err instanceof Error &&
      "code" in err &&
      Number((err as { code?: unknown }).code) === 1
    ) {
      return [];
    }
    if (
      args.includes("--worktree") &&
      err instanceof Error &&
      "code" in err &&
      Number((err as { code?: unknown }).code) === 128
    ) {
      return [];
    }
    fail(LOCAL_INTERPRETATION_HARDENING_FAILURE);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

function resolveGitPath(gitPath: string): string {
  return path.isAbsolute(gitPath)
    ? gitPath
    : path.resolve(process.cwd(), gitPath);
}

function isNodeErrorCode(err: unknown, code: string): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: unknown }).code === code
  );
}

async function assertEmptyOrMissingInfoAttributes(
  infoAttributes: string,
): Promise<void> {
  try {
    const attributesStat = await stat(infoAttributes);
    if (attributesStat.size > 0) {
      fail("canonical diff driver discovery failed");
    }
  } catch (err) {
    if (err instanceof ReviewArtifactsError) {
      throw err;
    }
    if (!isNodeErrorCode(err, "ENOENT")) {
      fail("canonical diff driver discovery failed");
    }
  }
}

async function gitDiffNumstats(
  range: string,
): Promise<
  Map<string, { additions: number; deletions: number; patchAvailable: boolean }>
> {
  const entries = new Map<
    string,
    { additions: number; deletions: number; patchAvailable: boolean }
  >();
  for (const entry of parseGitNumstatZ(
    await canonicalGitDiffMetadataRaw(["--numstat", "-z", range]),
  )) {
    entries.set(gitPathPairKey(entry), {
      additions: entry.additions,
      deletions: entry.deletions,
      patchAvailable: entry.patchAvailable,
    });
  }
  return entries;
}

function sha256Buffer(value: Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

function validatePriorThreadsSchema(
  envelope: JsonObject,
  options: ReviewArtifactOptions,
): void {
  if (
    !hasExactKeys(envelope, [
      "schema",
      "provider",
      "pr_number",
      "head_sha",
      "threads",
      "dropped",
    ]) ||
    stringField(envelope, "schema") !== options.expectedSchema ||
    stringField(envelope, "provider") !== options.provider ||
    !isPositiveInteger(envelope.pr_number) ||
    stringField(envelope, "head_sha") !== options.headSha ||
    !Array.isArray(envelope.threads) ||
    !Array.isArray(envelope.dropped)
  ) {
    fail("prior-thread shape validation failed");
  }

  for (const thread of envelope.threads) {
    if (!isPriorThread(thread)) {
      fail("prior-thread shape validation failed");
    }
    const threadObject = thread as JsonObject;
    for (const comment of arrayField(threadObject, "comments")) {
      const commentObject = comment as JsonObject;
      if (
        !isValidTimestamp(stringField(commentObject, "created_at")) ||
        !isValidTimestamp(stringField(commentObject, "updated_at"))
      ) {
        fail("prior-thread timestamp validation failed");
      }
    }
    const modelContext = stringField(threadObject, "model_context");
    const classification = stringField(threadObject, "classification");
    const isResolved = booleanField(threadObject, "is_resolved");
    const isOutdated = booleanField(threadObject, "is_outdated");
    const comments = arrayField(threadObject, "comments");
    const summary = stringField(threadObject, "summary");
    if (
      (modelContext === "include" &&
        !(
          classification === "actionable" &&
          !isResolved &&
          !isOutdated &&
          comments.length > 0
        )) ||
      (modelContext === "summarize" &&
        !(summary.trim().length > 0 && comments.length === 0)) ||
      (modelContext === "drop" && comments.length !== 0) ||
      (classification === "actionable" &&
        !isResolved &&
        !isOutdated &&
        modelContext !== "include")
    ) {
      fail("prior-thread model-context eligibility validation failed");
    }
    const line = nullableNumberField(threadObject, "line");
    const startLine = nullableNumberField(threadObject, "start_line");
    const originalLine = nullableNumberField(threadObject, "original_line");
    const originalStartLine = nullableNumberField(
      threadObject,
      "original_start_line",
    );
    if (
      (startLine !== null && line !== null && startLine > line) ||
      (originalStartLine !== null &&
        originalLine !== null &&
        originalStartLine > originalLine)
    ) {
      fail("prior-thread line range is inverted");
    }
  }

  for (const dropped of envelope.dropped) {
    if (!isDroppedThread(dropped)) {
      fail("dropped-thread shape validation failed");
    }
  }
}

async function validateDiffAnchors(
  options: ReviewArtifactOptions,
): Promise<void> {
  const scope = await validateScopeDecision(options);
  requireFlag("--findings-file", options.findingsFile);
  if (options.surface !== "pr-review") {
    fail("validate-diff-anchors requires --surface pr-review");
  }
  await assertReadableFile("--findings-file", options.findingsFile);
  validateSuffix("--findings-file", options.findingsFile, "-findings.json");
  const findings = await assertFindingsEnvelope(options.findingsFile);
  validateFindingsHead(findings, options.headSha);
  await validateSelectedDiffAnchors(scope, findings, options.headSha);
}

async function compareApprovedPayload(
  options: ReviewArtifactOptions,
): Promise<string> {
  const scope = await validateScopeDecision(options);
  if (options.surface !== "pr-review") {
    fail("compare-approved-payload requires --surface pr-review");
  }
  requireFlag("--findings-file", options.findingsFile);
  requireFlag("--review-body-file", options.reviewBodyFile);
  requireFlag("--review-payload-file", options.reviewPayloadFile);
  requireFlag("--review-event", options.reviewEvent);
  if (
    !["APPROVE", "REQUEST_CHANGES", "COMMENT"].includes(options.reviewEvent)
  ) {
    fail("--review-event must be APPROVE, REQUEST_CHANGES, or COMMENT");
  }
  await assertReadableFile("--findings-file", options.findingsFile);
  await assertReadableReviewBodyFile(options.reviewBodyFile);
  await assertReadableFile("--review-payload-file", options.reviewPayloadFile);
  validateSuffix("--findings-file", options.findingsFile, "-findings.json");
  validateSuffix(
    "--review-payload-file",
    options.reviewPayloadFile,
    "-review-payload.json",
  );

  const findings = await assertFindingsEnvelope(options.findingsFile);
  if (findings.schema !== "play-review/findings/v3")
    fail("new publication requires findings/v3 evidence");
  validateFindingsHead(findings, options.headSha);
  await validateSelectedDiffAnchors(scope, findings, options.headSha);
  const actualPayload = await readSingleJsonObject(
    options.reviewPayloadFile,
    "review payload JSON validation failed",
  );

  const expectedPayload = buildApprovedReviewPayload({
    headSha: options.headSha,
    reviewEvent: options.reviewEvent,
    reviewBody: await readFile(options.reviewBodyFile, "utf-8"),
    findings,
  });

  if (!jsonEqual(expectedPayload, actualPayload)) {
    fail("approved review payload does not match generated payload");
  }

  const tempDir = await mkdtemp(
    path.join(process.cwd(), ".ephemeral", ".expected-approved-payload."),
  );
  await rm(tempDir, { recursive: true, force: true });
  const expectedPath = tempDir;
  await writeFile(
    expectedPath,
    `${JSON.stringify(expectedPayload, null, 2)}\n`,
  );
  const output = await readFile(expectedPath, "utf-8");
  await rm(expectedPath, { force: true });
  return output;
}

async function validateApprovalSummary(
  options: ReviewArtifactOptions,
): Promise<string> {
  await requireRepoRoot();
  requireApprovalSummaryFlags(options);
  await validateHeadShaCommit(options.headSha);
  await assertReadableFile(
    "--approval-summary-file",
    options.approvalSummaryFile,
  );
  validateSuffix(
    "--approval-summary-file",
    options.approvalSummaryFile,
    "-approval-summary.json",
  );

  const summary = await readSingleJsonObject(
    options.approvalSummaryFile,
    "approval summary JSON validation failed",
  );
  validateApprovalSummarySchema(summary);

  const terminalState = stringField(
    summary,
    "terminal_state",
  ) as ApprovalTerminalState;
  const findingsFile = stringField(summary, "findings_file");
  const scopeDecisionFile = stringField(summary, "scope_decision_file");
  const fullRange = stringField(summary, "full_range");
  const selectedRange = stringField(summary, "selected_range");
  const baseRef = stringField(summary, "base_ref");

  if (stringField(summary, "surface") !== options.surface) {
    fail("approval summary surface mismatch");
  }
  if (stringField(summary, "review_head_sha") !== options.headSha) {
    fail("approval summary head mismatch");
  }
  if (fullRange !== `${baseRef}...HEAD`) {
    fail("approval summary full range does not match base_ref");
  }
  validateSummaryBaseRef(baseRef);
  if (!(await gitRefExists(`${baseRef}^{commit}`))) {
    fail("approval summary base_ref does not resolve");
  }
  await requireRangeExists(gitExecutionRange(fullRange, options.headSha));
  await requireRangeExists(gitExecutionRange(selectedRange, options.headSha));

  if (options.expectedFindingsFile.length > 0) {
    validateDirectChildPath(
      "--expected-findings-file",
      options.expectedFindingsFile,
    );
    validateSuffix(
      "--expected-findings-file",
      options.expectedFindingsFile,
      "-findings.json",
    );
    if (options.expectedFindingsFile !== findingsFile) {
      fail("approval summary linked findings path mismatch");
    }
  }
  if (options.expectedScopeDecisionFile.length > 0) {
    validateDirectChildPath(
      "--expected-scope-decision-file",
      options.expectedScopeDecisionFile,
    );
    validateSuffix(
      "--expected-scope-decision-file",
      options.expectedScopeDecisionFile,
      "-scope-decision.json",
    );
    if (options.expectedScopeDecisionFile !== scopeDecisionFile) {
      fail("approval summary linked scope-decision path mismatch");
    }
  }

  await assertReadableFile("--findings-file", findingsFile);
  validateSuffix("--findings-file", findingsFile, "-findings.json");
  await validateFindingsPathMatchesHead(findingsFile, options.headSha);
  await assertReadableFile("--scope-decision-file", scopeDecisionFile);
  validateSuffix(
    "--scope-decision-file",
    scopeDecisionFile,
    "-scope-decision.json",
  );

  const scope = await readSingleJsonObject(
    scopeDecisionFile,
    "scope decision JSON validation failed",
  );
  validateScopeShape(scope, "branch-review/scope-decision/v1");
  await validateScopeDecision(
    scopeOptionsForApprovalSummary(options, summary, scope),
  );
  validateApprovalScopeLink(summary, scope);

  const findings = await assertFindingsEnvelope(findingsFile);
  validateFindingsHead(findings, options.headSha);
  if (
    summary.verification_state !== objectField(findings, "verification").state
  )
    fail("approval verification state mismatch");
  await validateApprovalDigest(
    "approval summary findings digest mismatch",
    findingsFile,
    stringField(summary, "findings_sha256"),
  );
  await validateApprovalDigest(
    "approval summary scope-decision digest mismatch",
    scopeDecisionFile,
    stringField(summary, "scope_decision_sha256"),
  );

  const counts = findingsCounts(findings);
  if (numberField(summary, "blocker_count") !== counts.blockerCount) {
    fail("approval summary blocker count mismatch");
  }
  if (numberField(summary, "nit_count") !== counts.nitCount) {
    fail("approval summary nit count mismatch");
  }
  if (
    numberField(summary, "carry_forward_count") !== counts.carryForwardCount
  ) {
    fail("approval summary carry-forward count mismatch");
  }
  if (
    numberField(summary, "incomplete_topical_count") !==
    counts.incompleteTopicalCount
  ) {
    fail("approval summary incomplete topical count mismatch");
  }
  validateTerminalStateMatchesCounts(terminalState, counts);

  if (!options.emitGateResult) {
    return "";
  }
  return `${JSON.stringify({
    terminal_state: terminalState,
    gate_result: gateResultForApprovalTerminalState(terminalState),
  })}\n`;
}

async function validateRiskSignals(
  options: ReviewArtifactOptions,
): Promise<void> {
  await requireRepoRoot();
  requireRiskSignalsFlags(options);
  rejectRiskSignalsExtraFlags(options);
  await validateHeadShaCommit(options.headSha);
  await validateCurrentHead(options.headSha);
  await assertReadableFile("--risk-signals-file", options.riskSignalsFile);
  validateSuffix(
    "--risk-signals-file",
    options.riskSignalsFile,
    "-risk-signals.json",
  );

  const riskSignals = await readSingleJsonObject(
    options.riskSignalsFile,
    "risk-signals JSON validation failed",
  );
  validateRiskSignalsSchema(riskSignals, options.expectedSchema);

  const reviewedHeadSha = stringField(riskSignals, "reviewed_head_sha");
  if (!isSha(reviewedHeadSha)) {
    fail("risk-signals head is malformed");
  }
  if (reviewedHeadSha !== options.headSha) {
    fail("risk-signals head mismatch");
  }

  const reviewedRange = stringField(riskSignals, "reviewed_range");
  if (reviewedRange !== options.expectedReviewedRange) {
    fail("risk-signals reviewed range mismatch");
  }
  await requireRangeExists(gitExecutionRange(reviewedRange, options.headSha));

  const reviewedBaseRef = stringField(riskSignals, "reviewed_base_ref");
  const rangeBaseRef = rangeBaseSide(reviewedRange);
  if (reviewedBaseRef !== rangeBaseRef) {
    fail("risk-signals base ref mismatch");
  }

  const reviewedBaseSha = stringField(riskSignals, "reviewed_base_sha");
  if (!(await gitRefExists(`${reviewedBaseSha}^{commit}`))) {
    fail("risk-signals base sha does not resolve");
  }
  const rangeBaseSha = (await git(["rev-parse", `${rangeBaseRef}^{commit}`]))
    .trim()
    .split("\n")[0];
  if (reviewedBaseSha !== rangeBaseSha) {
    fail("risk-signals base sha mismatch");
  }

  const expectedFiles = await changedFiles(
    gitExecutionRange(reviewedRange, options.headSha),
  );
  const changedFilesClaim = stringArrayField(riskSignals, "changed_files");
  if (new Set(changedFilesClaim).size !== changedFilesClaim.length) {
    fail("risk-signals changed files contain duplicates");
  }
  const actualFiles = uniqueSorted(changedFilesClaim);
  if (!jsonEqual(expectedFiles, actualFiles)) {
    fail("risk-signals changed files do not match expected range");
  }
}

function requireRiskSignalsFlags(options: ReviewArtifactOptions): void {
  requireFlag("--surface", options.surface);
  requireFlag("--head-sha", options.headSha);
  requireFlag("--risk-signals-file", options.riskSignalsFile);
  requireFlag("--expected-schema", options.expectedSchema);
  requireFlag("--expected-reviewed-range", options.expectedReviewedRange);
  if (options.surface !== "branch-review") {
    fail("validate-risk-signals requires --surface branch-review");
  }
  if (options.expectedSchema !== "branch-review/risk-signals/v1") {
    fail("--expected-schema must be branch-review/risk-signals/v1");
  }
}

function rejectRiskSignalsExtraFlags(options: ReviewArtifactOptions): void {
  const allowed = new Set([
    "--surface",
    "--head-sha",
    "--risk-signals-file",
    "--expected-schema",
    "--expected-reviewed-range",
  ]);
  const extraFlag = options.providedFlags.find((flag) => !allowed.has(flag));
  if (extraFlag !== undefined) {
    fail(`validate-risk-signals does not accept ${extraFlag}`);
  }
}

function rangeBaseSide(range: string): string {
  if (range.endsWith("...HEAD")) {
    return range.slice(0, -"...HEAD".length);
  }
  if (range.endsWith("..HEAD")) {
    return range.slice(0, -"..HEAD".length);
  }
  fail("risk-signals reviewed range mismatch");
}

function validateRiskSignalsSchema(
  riskSignals: JsonObject,
  expectedSchema: string,
): void {
  try {
    const topLevelKeys = [
      "schema",
      "producer",
      "evidence_source",
      "reviewed_base_ref",
      "reviewed_base_sha",
      "reviewed_head_sha",
      "reviewed_range",
      "changed_files",
      "signals",
      "canonical_docs_may_be_affected",
      "end_user_diagnostics_may_be_affected",
    ];
    const optionalTopLevelKeys = [
      ...(Object.hasOwn(riskSignals, "notes") ? ["notes"] : []),
      ...(Object.hasOwn(riskSignals, "contract_example_discipline")
        ? ["contract_example_discipline"]
        : []),
    ];
    if (
      !hasExactKeys(riskSignals, [...topLevelKeys, ...optionalTopLevelKeys]) ||
      stringField(riskSignals, "schema") !== expectedSchema ||
      stringField(riskSignals, "producer") !== "play-subagent-execution" ||
      stringField(riskSignals, "reviewed_base_ref").length === 0 ||
      !isSha(stringField(riskSignals, "reviewed_base_sha")) ||
      stringField(riskSignals, "reviewed_head_sha").length === 0 ||
      stringField(riskSignals, "reviewed_range").length === 0 ||
      !stringArrayField(riskSignals, "changed_files").every(
        isSafeRiskSignalRepoPath,
      ) ||
      typeof riskSignals.canonical_docs_may_be_affected !== "boolean" ||
      typeof riskSignals.end_user_diagnostics_may_be_affected !== "boolean" ||
      (Object.hasOwn(riskSignals, "notes") &&
        typeof riskSignals.notes !== "string")
    ) {
      fail("risk-signals schema mismatch");
    }
    validateRiskSignalsEvidenceSource(
      objectField(riskSignals, "evidence_source"),
    );
    validateRiskSignalsSignals(objectField(riskSignals, "signals"));
    if (Object.hasOwn(riskSignals, "contract_example_discipline")) {
      validateRiskSignalsContractExampleDiscipline(
        objectField(riskSignals, "contract_example_discipline"),
      );
    }
  } catch (err) {
    if (
      err instanceof ReviewArtifactsError &&
      err.message === "runtime validation failed"
    ) {
      fail("risk-signals schema mismatch");
    }
    throw err;
  }
}

function validateRiskSignalsContractExampleDiscipline(
  context: JsonObject,
): void {
  if (
    !hasExactKeys(context, [
      "present",
      "source",
      "obligations",
      "consumer_rule",
      "proof_obligations",
    ]) ||
    context.present !== true ||
    stringField(context, "source") !==
      "extracted-plan-task-execution-context" ||
    !isBoundedRiskSignalsText(stringField(context, "obligations")) ||
    !isBoundedRiskSignalsText(stringField(context, "consumer_rule"))
  ) {
    fail("risk-signals schema mismatch");
  }
  const proofObligations = objectField(context, "proof_obligations");
  if (
    !hasExactKeys(proofObligations, [
      "valid_examples_pass",
      "invalid_families_fail",
    ]) ||
    proofObligations.valid_examples_pass !== true ||
    proofObligations.invalid_families_fail !== true
  ) {
    fail("risk-signals schema mismatch");
  }
}

function isBoundedRiskSignalsText(value: string): boolean {
  return value.length > 0 && value.length <= 4000 && !value.includes("\0");
}

function validateRiskSignalsEvidenceSource(evidenceSource: JsonObject): void {
  const keys = Object.keys(evidenceSource);
  if (
    !keys.includes("kind") ||
    !keys.every((key) => ["kind", "path", "summary"].includes(key)) ||
    stringField(evidenceSource, "kind") !== "executor-terminal-handoff" ||
    (Object.hasOwn(evidenceSource, "path") &&
      !isSafeRiskSignalRepoPath(stringField(evidenceSource, "path"))) ||
    (Object.hasOwn(evidenceSource, "summary") &&
      typeof evidenceSource.summary !== "string")
  ) {
    fail("risk-signals schema mismatch");
  }
}

function validateRiskSignalsSignals(signals: JsonObject): void {
  const signalKeys = [
    "user_facing_behavior",
    "documentation_examples",
    "diagnostics",
    "contract",
    "generated_output",
    "governance_path",
  ];
  if (
    !hasExactKeys(signals, signalKeys) ||
    !signalKeys.every((key) =>
      ["none", "present", "unknown"].includes(stringField(signals, key)),
    )
  ) {
    fail("risk-signals schema mismatch");
  }
}

function requireApprovalSummaryFlags(options: ReviewArtifactOptions): void {
  requireFlag("--approval-summary-file", options.approvalSummaryFile);
  requireFlag("--head-sha", options.headSha);
  requireFlag("--surface", options.surface);
  if (options.surface !== "branch-review") {
    fail("validate-approval-summary requires --surface branch-review");
  }
}

function validateApprovalSummarySchema(summary: JsonObject): void {
  if ("gate_passed" in summary) {
    fail("approval summary contains forbidden field: gate_passed");
  }
  try {
    if (
      !hasExactKeys(summary, [
        "schema",
        "surface",
        "review_head_sha",
        "base_ref",
        "full_range",
        "selected_range",
        "scope_decision_file",
        "scope_decision_sha256",
        "findings_file",
        "findings_sha256",
        "terminal_state",
        "blocker_count",
        "nit_count",
        "carry_forward_count",
        "incomplete_topical_count",
        "verification_state",
      ]) ||
      stringField(summary, "schema") !== "branch-review/approval-summary/v2" ||
      stringField(summary, "surface") !== "branch-review" ||
      !isSha(stringField(summary, "review_head_sha")) ||
      stringField(summary, "base_ref").length === 0 ||
      stringField(summary, "full_range").length === 0 ||
      stringField(summary, "selected_range").length === 0 ||
      !isDirectEphemeralPath(stringField(summary, "scope_decision_file")) ||
      !isDirectEphemeralPath(stringField(summary, "findings_file")) ||
      !isSha256(stringField(summary, "scope_decision_sha256")) ||
      !isSha256(stringField(summary, "findings_sha256")) ||
      !isNonNegativeInteger(summary.blocker_count) ||
      !isNonNegativeInteger(summary.nit_count) ||
      !isNonNegativeInteger(summary.carry_forward_count) ||
      !isNonNegativeInteger(summary.incomplete_topical_count)
    ) {
      fail("approval summary schema mismatch");
    }
  } catch (err) {
    if (
      err instanceof ReviewArtifactsError &&
      err.message === "runtime validation failed"
    ) {
      fail("approval summary schema mismatch");
    }
    throw err;
  }
  if (!isApprovalTerminalState(stringField(summary, "terminal_state"))) {
    fail("approval summary terminal_state is invalid");
  }
}

function validateSummaryBaseRef(baseRef: string): void {
  if (
    baseRef.length === 0 ||
    baseRef.startsWith("-") ||
    baseRef.includes("..") ||
    /\s/u.test(baseRef)
  ) {
    fail("approval summary base_ref is invalid");
  }
}

function validateApprovalScopeLink(
  summary: JsonObject,
  scope: JsonObject,
): void {
  if (stringField(scope, "surface") !== "branch-review") {
    fail("linked scope decision surface mismatch");
  }
  if (
    stringField(scope, "head_sha") !== stringField(summary, "review_head_sha")
  ) {
    fail("linked scope decision head mismatch");
  }
  if (stringField(scope, "full_range") !== stringField(summary, "full_range")) {
    fail("linked scope decision full range mismatch");
  }
  if (
    stringField(scope, "selected_range") !==
    stringField(summary, "selected_range")
  ) {
    fail("linked scope decision selected range mismatch");
  }
}

function scopeOptionsForApprovalSummary(
  options: ReviewArtifactOptions,
  summary: JsonObject,
  scope: JsonObject,
): ReviewArtifactOptions {
  const priorContext = objectField(scope, "prior_context");
  const priorPath = nullableStringField(priorContext, "path") ?? "null";
  return {
    ...EMPTY_OPTIONS,
    surface: "branch-review",
    headSha: options.headSha,
    baseRef: stringField(summary, "base_ref"),
    scopeDecision: stringField(summary, "scope_decision_file"),
    expectedSchema: "branch-review/scope-decision/v1",
    priorContextKind: stringField(priorContext, "kind"),
    priorContextPath: priorPath,
    governedPathPattern: BRANCH_REVIEW_GOVERNED_PATH_PATTERN,
    configuredPathPattern: options.configuredPathPattern,
    maxNarrowChangedFiles: BRANCH_REVIEW_MAX_NARROW_CHANGED_FILES,
  };
}

async function validateApprovalDigest(
  message: string,
  file: string,
  expectedDigest: string,
): Promise<void> {
  const digest = createHash("sha256")
    .update(await readFile(file, "utf-8"))
    .digest("hex");
  if (digest !== expectedDigest) {
    fail(message);
  }
}

function findingsCounts(findings: JsonObject): {
  blockerCount: number;
  nitCount: number;
  carryForwardCount: number;
  incompleteTopicalCount: number;
} {
  const currentFindings = arrayField(findings, "findings").map(
    (item) => item as JsonObject,
  );
  const carryForwardFindings = arrayField(findings, "carry_forward").map(
    (item) => item as JsonObject,
  );
  const remainingFindings = uniqueFindingsByContent([
    ...currentFindings,
    ...carryForwardFindings,
  ]);
  return {
    blockerCount: remainingFindings.filter(isTrueBlockingFinding).length,
    nitCount: remainingFindings.filter(isNonblockingFeedbackFinding).length,
    carryForwardCount: carryForwardFindings.filter(
      isCarryForwardFeedbackFinding,
    ).length,
    incompleteTopicalCount: incompleteTopicalRoutes(findings).length,
  };
}

function isTrueBlockingFinding(finding: JsonObject): boolean {
  return (
    stringField(finding, "severity") === "Blocking" &&
    finding.critic !== "INVALID" &&
    finding.critic !== "DOWNGRADE"
  );
}

function isNonblockingFeedbackFinding(finding: JsonObject): boolean {
  return (
    finding.critic !== "INVALID" &&
    (stringField(finding, "severity") === "Nit" ||
      (stringField(finding, "severity") === "Blocking" &&
        finding.critic === "DOWNGRADE"))
  );
}

function isCarryForwardFeedbackFinding(finding: JsonObject): boolean {
  return finding.critic !== "INVALID";
}

function uniqueFindingsByContent(
  findings: readonly JsonObject[],
): JsonObject[] {
  const unique: JsonObject[] = [];
  for (const finding of findings) {
    if (!unique.some((existing) => jsonEqual(existing, finding))) {
      unique.push(finding);
    }
  }
  return unique;
}

function validateTerminalStateMatchesCounts(
  terminalState: ApprovalTerminalState,
  counts: {
    blockerCount: number;
    nitCount: number;
    carryForwardCount: number;
    incompleteTopicalCount: number;
  },
): void {
  if (terminalState === "invalid") {
    return;
  }
  const expectedState =
    counts.incompleteTopicalCount > 0 || counts.blockerCount > 0
      ? "blocked"
      : counts.nitCount > 0 || counts.carryForwardCount > 0
        ? "approved_with_nits"
        : "approved";
  if (terminalState !== expectedState) {
    fail("approval summary terminal_state contradicts counts");
  }
}

export function gateResultForApprovalTerminalState(
  terminalState: ApprovalTerminalState,
): ApprovalGateResult {
  switch (terminalState) {
    case "approved":
    case "approved_with_nits":
      return "passing";
    case "blocked":
    case "invalid":
      return "blocking";
  }
}

async function validateSelectedDiffAnchors(
  scope: JsonObject,
  findings: JsonObject,
  headSha: string,
): Promise<void> {
  const selectedRange = stringField(scope, "selected_range");
  const selectedExecRange = gitExecutionRange(selectedRange, headSha);
  for (const finding of arrayField(findings, "findings").map(
    (item) => item as JsonObject,
  )) {
    if (!["natural", "missing-file"].includes(stringField(finding, "anchor"))) {
      continue;
    }
    const line = numberField(finding, "line");
    const lineHunk = await diffHunkForFileLine(
      selectedExecRange,
      stringField(finding, "path"),
      line,
    );
    if (lineHunk === null) {
      fail("inline anchor is outside selected review diff");
    }
    const startLine = nullableNumberField(finding, "start_line");
    if (startLine !== null) {
      if (startLine > line) {
        fail("diff anchor line range is inverted");
      }
      const startHunk = await diffHunkForFileLine(
        selectedExecRange,
        stringField(finding, "path"),
        startLine,
      );
      if (startHunk === null) {
        fail("inline anchor is outside selected review diff");
      }
      if (startHunk !== lineHunk) {
        fail("inline anchor range crosses selected review diff hunks");
      }
    }
  }
}

async function assertFindingsEnvelope(file: string): Promise<JsonObject> {
  const envelope = await readSingleJsonObject(
    file,
    "findings envelope JSON validation failed",
  );
  try {
    validateFindingsEnvelopeSchema(envelope);
  } catch (err) {
    if (
      err instanceof ReviewArtifactsError &&
      err.message === "runtime validation failed"
    ) {
      fail("findings envelope validation failed");
    }
    throw err;
  }
  return envelope;
}

function validateFindingsHead(findings: JsonObject, headSha: string): void {
  if (findings.review_head_sha !== headSha)
    fail("findings review head mismatch");
}

export function validateTargetedReviewEvidence(envelope: JsonObject): void {
  const reject = () =>
    fail("findings envelope validation failed: targeted review evidence");
  const text = (value: unknown): value is string =>
    typeof value === "string" && value.trim().length > 0;
  const head = stringField(envelope, "review_head_sha");
  if (!isSha(head)) reject();
  const verification = objectField(envelope, "verification");
  if (
    !hasExactKeys(verification, ["state", "selected_ids", "reason"]) ||
    !text(verification.reason)
  )
    reject();
  const selected = stringArrayField(verification, "selected_ids");
  if (new Set(selected).size !== selected.length) reject();
  const byId = new Map<string, JsonObject>();
  const selectedClaims: string[] = [];
  for (const key of ["findings", "carry_forward"]) {
    const local = new Set<string>();
    for (const item of arrayField(envelope, key)) {
      const finding = item as JsonObject;
      if (
        !isFinding(finding) ||
        !["severity", "category", "anchor"].every(
          (key) => typeof finding[key] === "string",
        ) ||
        !text(finding.why) ||
        !text(finding.recommendation) ||
        finding.body !==
          `**${finding.severity} | ${finding.category}** — ${finding.why}\n\n**Recommendation:** ${finding.recommendation}`
      )
        reject();
      const id = stringField(finding, "id");
      if (
        !/^[A-Za-z0-9_-]+$/u.test(id) ||
        local.has(id) ||
        !isSha(stringField(finding, "origin_head_sha"))
      )
        reject();
      local.add(id);
      const previous = byId.get(id);
      if (previous) {
        if (!jsonEqual(previous, finding)) reject();
        continue;
      }
      byId.set(id, finding);
      const assessment = objectField(finding, "assessment");
      if (
        !hasExactKeys(assessment, [
          "state",
          "assessed_head_sha",
          "reuse_checked_head_sha",
          "basis",
          "selection",
          "verification",
        ]) ||
        !text(assessment.basis)
      )
        reject();
      if (!isSha(stringField(assessment, "assessed_head_sha"))) reject();
      if (assessment.state === "fresh") {
        if (
          assessment.assessed_head_sha !== head ||
          assessment.reuse_checked_head_sha !== null
        )
          reject();
      } else if (assessment.state === "reused") {
        if (
          finding.severity !== "Nit" ||
          assessment.selection !== "none" ||
          assessment.reuse_checked_head_sha !== head
        )
          reject();
      } else reject();
      if (assessment.selection === "none") {
        if (
          finding.critic !== null ||
          assessment.verification !== "not-required"
        )
          reject();
      } else {
        if (
          !["consequential", "disputed", "uncertain"].includes(
            stringField(assessment, "selection"),
          ) ||
          finding.severity !== "Blocking"
        )
          reject();
        selectedClaims.push(id);
        if (assessment.verification === "completed") {
          if (
            !["VALID", "INVALID", "DOWNGRADE"].includes(
              stringField(finding, "critic"),
            )
          )
            reject();
        } else if (assessment.verification === "incomplete") {
          if (finding.critic !== null) reject();
        } else reject();
      }
    }
  }
  if (!jsonEqual([...selected].sort(), selectedClaims.sort())) reject();
  const routes = arrayField(
    envelope,
    "incomplete_review_routes",
  ) as JsonObject[];
  if (
    new Set(routes.map((route) => route.route)).size !== routes.length ||
    routes.some(
      (route) =>
        !hasExactKeys(route, ["route", "disposition"]) ||
        !["independent-review", "targeted-verification"].includes(
          stringField(route, "route"),
        ) ||
        !["NEEDS_CONTEXT", "FAILED", "CONTROLLER_OBSERVED_FAILURE"].includes(
          stringField(route, "disposition"),
        ),
    )
  )
    reject();
  const verificationIncomplete = routes.some(
    (route) => route.route === "targeted-verification",
  );
  if (
    routes.some((route) => route.route === "independent-review") &&
    (byId.size > 0 ||
      arrayField(envelope, "prior_dispositions").length > 0 ||
      verification.state !== "not-required" ||
      selected.length > 0 ||
      verificationIncomplete)
  )
    reject();
  if (selected.length === 0) {
    if (verification.state !== "not-required" || verificationIncomplete)
      reject();
  } else if (verification.state === "completed") {
    if (
      verificationIncomplete ||
      selected.some(
        (id) =>
          objectField(byId.get(id) as JsonObject, "assessment").verification !==
          "completed",
      )
    )
      reject();
  } else if (verification.state === "incomplete") {
    if (
      !verificationIncomplete ||
      selected.some(
        (id) =>
          objectField(byId.get(id) as JsonObject, "assessment").verification !==
          "incomplete",
      )
    )
      reject();
  } else reject();
  if (envelope.presentation_overrides !== undefined) {
    const overrides = arrayField(
      envelope,
      "presentation_overrides",
    ) as JsonObject[];
    const seen = new Set<string>();
    for (const override of overrides) {
      const id = stringField(override, "id");
      const finding = byId.get(id);
      if (!finding || finding.critic === "INVALID" || seen.has(id)) reject();
      seen.add(id);
      if (override.action === "drop") {
        if (!hasExactKeys(override, ["id", "action"])) reject();
      } else if (override.action === "reclassify") {
        if (
          !hasExactKeys(override, ["id", "action", "severity", "category"]) ||
          !["Blocking", "Nit"].includes(stringField(override, "severity")) ||
          ![
            "Logic",
            "Safety",
            "Architecture",
            "Tests",
            "Maintainability",
            "Documentation",
            "Contracts",
          ].includes(stringField(override, "category"))
        )
          reject();
      } else reject();
    }
  }
  const resolved = new Set<string>();
  for (const item of arrayField(envelope, "prior_dispositions")) {
    const record = item as JsonObject;
    const id = stringField(record, "id");
    if (
      !hasExactKeys(record, [
        "id",
        "origin_head_sha",
        "status",
        "assessed_head_sha",
        "reason",
      ]) ||
      !/^[A-Za-z0-9_-]+$/u.test(id) ||
      resolved.has(id) ||
      byId.has(id) ||
      !isSha(stringField(record, "origin_head_sha")) ||
      record.assessed_head_sha !== head ||
      !["resolved", "invalid"].includes(stringField(record, "status")) ||
      !text(record.reason)
    )
      reject();
    resolved.add(id);
  }
}

function validateFindingsEnvelopeSchema(envelope: JsonObject): void {
  if (
    envelope.schema !== "play-review/findings/v3" ||
    !Array.isArray(envelope.findings) ||
    !Array.isArray(envelope.carry_forward) ||
    !Array.isArray(envelope.incomplete_review_routes)
  )
    fail("findings envelope validation failed");
  validateTargetedReviewEvidence(envelope);
}

function incompleteTopicalRoutes(envelope: JsonObject): JsonObject[] {
  return arrayField(envelope, "incomplete_review_routes").map(
    (item) => item as JsonObject,
  );
}

function allFindings(envelope: JsonObject): JsonObject[] {
  return [
    ...arrayField(envelope, "findings"),
    ...arrayField(envelope, "carry_forward"),
  ].map((item) => item as JsonObject);
}

function validateScopeShape(scope: JsonObject, expectedSchema: string): void {
  try {
    validateScopeShapeSchema(scope, expectedSchema);
  } catch (err) {
    if (
      err instanceof ReviewArtifactsError &&
      err.message === "runtime validation failed"
    ) {
      fail("scope decision schema mismatch");
    }
    throw err;
  }
}

function validateScopeShapeSchema(
  scope: JsonObject,
  expectedSchema: string,
): void {
  const baseScopeKeys = [
    "schema",
    "surface",
    "mode",
    "selected_range",
    "full_range",
    "candidate_narrow_range",
    "is_followup_narrow",
    "selection_reason",
    "escalation_reasons",
    "last_reviewed_sha",
    "head_sha",
    "changed_files",
    "language_hints",
    "prior_context",
    "mechanical_facts",
    "semantic_decision",
  ];
  const expectedScopeKeys =
    expectedSchema === "branch-review/scope-decision/v1"
      ? [...baseScopeKeys, "scope_reason_codes", "scope_explanation"]
      : expectedSchema === "pr-review/scope-decision/v1"
        ? [...baseScopeKeys, "artifacts"]
        : baseScopeKeys;

  // Name only fixed contract fields. Never echo arbitrary keys or values from
  // an untrusted scope object into a diagnostic.
  if (expectedSchema === "pr-review/scope-decision/v1") {
    for (const branchOnlyKey of ["scope_reason_codes", "scope_explanation"]) {
      if (Object.hasOwn(scope, branchOnlyKey)) {
        fail(
          `scope decision schema mismatch: ${branchOnlyKey} is not allowed for pr-review`,
        );
      }
    }
  }
  if (
    expectedSchema === "branch-review/scope-decision/v1" &&
    !Object.hasOwn(scope, "scope_reason_codes")
  ) {
    fail("scope_reason_codes is required");
  }
  if (
    expectedSchema === "branch-review/scope-decision/v1" &&
    !Object.hasOwn(scope, "scope_explanation")
  ) {
    fail("scope_explanation is required");
  }
  if (
    typeof scope.candidate_narrow_range !== "string" ||
    scope.candidate_narrow_range.length === 0
  ) {
    fail(
      "scope decision schema mismatch: candidate_narrow_range must be a nonempty string",
    );
  }

  if (
    !hasExactKeys(scope, expectedScopeKeys) ||
    stringField(scope, "schema") !== expectedSchema ||
    !["pr-review", "branch-review"].includes(stringField(scope, "surface")) ||
    !["initial", "follow-up"].includes(stringField(scope, "mode")) ||
    !isSha(stringField(scope, "head_sha")) ||
    stringField(scope, "full_range").length === 0 ||
    stringField(scope, "selected_range").length === 0 ||
    stringField(scope, "candidate_narrow_range").length === 0 ||
    !isNullableSha(scope.last_reviewed_sha) ||
    typeof scope.is_followup_narrow !== "boolean" ||
    stringField(scope, "selection_reason").length === 0 ||
    !stringArrayField(scope, "language_hints").every(
      (hint) => hint.length >= 0,
    ) ||
    !stringArrayField(scope, "escalation_reasons").every(
      (reason) => reason.length > 0,
    )
  ) {
    fail("scope decision schema mismatch");
  }
  if (!stringArrayField(scope, "changed_files").every(isRepoPath)) {
    fail("scope changed files contain invalid path identity");
  }

  if (expectedSchema === "branch-review/scope-decision/v1") {
    validateBranchScopeReasonShape(scope);
  }
  if (expectedSchema === "pr-review/scope-decision/v1") {
    validatePrReviewScopeArtifactsShape(scope);
  }

  const priorContext = objectField(scope, "prior_context");
  if (
    !["github-prior-threads", "branch-findings", "none"].includes(
      stringField(priorContext, "kind"),
    ) ||
    !(priorContext.path === null || typeof priorContext.path === "string") ||
    (stringField(priorContext, "kind") !== "none" &&
      !isDirectEphemeralPath(String(priorContext.path)))
  ) {
    fail("scope decision schema mismatch");
  }

  const mechanicalFacts = objectField(scope, "mechanical_facts");
  if (
    !hasExactKeys(mechanicalFacts, [
      "changed_file_count",
      "followup_sha_usable",
      "mechanical_escalate_full",
      "mechanical_escalation_reason",
    ]) ||
    !isNonNegativeInteger(mechanicalFacts.changed_file_count) ||
    typeof mechanicalFacts.followup_sha_usable !== "boolean" ||
    typeof mechanicalFacts.mechanical_escalate_full !== "boolean" ||
    typeof mechanicalFacts.mechanical_escalation_reason !== "string"
  ) {
    fail("scope decision schema mismatch");
  }

  const semanticDecision = objectField(scope, "semantic_decision");
  if (
    !hasExactKeys(semanticDecision, ["checked", "ambiguous", "notes"]) ||
    typeof semanticDecision.checked !== "boolean" ||
    typeof semanticDecision.ambiguous !== "boolean" ||
    typeof semanticDecision.notes !== "string"
  ) {
    fail("scope decision schema mismatch");
  }
}

function validatePrReviewScopeArtifactsShape(scope: JsonObject): void {
  const artifacts = objectField(scope, "artifacts");
  if (
    !hasExactKeys(artifacts, [
      "provider_scope_evidence_file",
      "provider_scope_evidence_sha256",
    ]) ||
    !isDirectEphemeralPath(
      stringField(artifacts, "provider_scope_evidence_file"),
    ) ||
    !stringField(artifacts, "provider_scope_evidence_file").endsWith(
      "-provider-scope-evidence.json",
    ) ||
    !isSha256(stringField(artifacts, "provider_scope_evidence_sha256"))
  ) {
    fail("scope decision schema mismatch");
  }
}

function validateBranchScopeReasonShape(scope: JsonObject): void {
  const codes = branchScopeReasonCodes(scope);
  const explanation = stringField(scope, "scope_explanation");
  if (explanation.trim().length === 0) {
    fail("scope_explanation must not be empty");
  }

  const seen = new Set<string>();
  for (const code of codes) {
    if (RESERVED_BRANCH_SCOPE_REASON_CODES.has(code)) {
      fail(`reserved scope reason code: ${code}`);
    }
    if (!ACCEPTED_BRANCH_SCOPE_REASON_CODES.has(code)) {
      fail(`unknown scope reason code: ${code}`);
    }
    if (seen.has(code)) {
      fail(`duplicate scope reason code: ${code}`);
    }
    seen.add(code);
  }
}

function branchScopeReasonCodes(scope: JsonObject): string[] {
  if (!Array.isArray(scope.scope_reason_codes)) {
    fail("scope_reason_codes must be an array");
  }
  if (
    !scope.scope_reason_codes.every((code) => typeof code === "string") ||
    !stringArrayField(scope, "scope_reason_codes").every(
      (code) => code.length > 0,
    )
  ) {
    fail("scope_reason_codes must contain non-empty strings");
  }
  return stringArrayField(scope, "scope_reason_codes");
}

function validateBranchScopeReasonConsistency(
  scopeReasonCodes: string[],
  facts: {
    isNarrow: boolean;
    isInitial: boolean;
    escalationReasons: readonly string[];
    semanticAmbiguous: boolean;
    expectedMechanicalCodes: ReadonlySet<string>;
  },
): void {
  const actualCodes = new Set(scopeReasonCodes);
  if (facts.isNarrow) {
    if (
      scopeReasonCodes.length !== 1 ||
      scopeReasonCodes[0] !== "narrow_allowed"
    ) {
      fail("narrow follow-up requires scope_reason_codes narrow_allowed");
    }
    return;
  }

  if (actualCodes.has("narrow_allowed")) {
    fail("narrow_allowed requires narrow follow-up scope");
  }
  if (facts.isInitial && !actualCodes.has("range_validation")) {
    fail("initial full review requires scope_reason_codes range_validation");
  }

  const expectedCodes = new Set(facts.expectedMechanicalCodes);
  for (const reason of facts.escalationReasons) {
    if (SURFACE_CHANGE_ESCALATION_REASONS.has(reason)) {
      expectedCodes.add("language_or_surface_change");
    }
    if (CONTRACT_RISK_ESCALATION_REASONS.has(reason)) {
      expectedCodes.add("semantic_contract_risk");
    }
  }
  if (facts.semanticAmbiguous) {
    expectedCodes.add("semantic_contract_risk");
  }

  if (!setEquals(actualCodes, expectedCodes)) {
    fail("scope reason codes do not match escalation reasons");
  }
}

function requireScopeFlags(options: ReviewArtifactOptions): void {
  requireFlag("--scope-decision-file", options.scopeDecision);
  requireFlag("--surface", options.surface);
  requireFlag("--expected-schema", options.expectedSchema);
  requireFlag("--expected-prior-context-kind", options.priorContextKind);
  requireFlag("--expected-prior-context-path", options.priorContextPath);
  requireFlag("--governed-path-pattern", options.governedPathPattern);
  requireFlag("--max-narrow-changed-files", options.maxNarrowChangedFiles);
  if (!["pr-review", "branch-review"].includes(options.surface)) {
    fail("--surface must be pr-review or branch-review");
  }
  if (
    ![
      "pr-review/scope-decision/v1",
      "branch-review/scope-decision/v1",
    ].includes(options.expectedSchema)
  ) {
    fail("--expected-schema is invalid");
  }
  if (options.expectedSchema !== `${options.surface}/scope-decision/v1`) {
    fail("--expected-schema does not match --surface");
  }
  if (
    !["github-prior-threads", "branch-findings", "none"].includes(
      options.priorContextKind,
    )
  ) {
    fail("--expected-prior-context-kind is invalid");
  }
  validatePriorContextSurface(options.priorContextKind, options.surface);
  if (
    options.priorContextKind === "none" &&
    options.priorContextPath !== "null"
  ) {
    fail("none prior context requires null path");
  }
  if (
    options.priorContextPath !== "null" &&
    (options.priorContextPath.length === 0 ||
      options.priorContextPath.startsWith("/") ||
      options.priorContextPath.includes("..") ||
      options.priorContextPath.includes("//") ||
      options.priorContextPath.includes("/./") ||
      options.priorContextPath.startsWith("./"))
  ) {
    fail("--expected-prior-context-path must be repo-relative or null");
  }
  if (!/^[0-9]+$/u.test(options.maxNarrowChangedFiles)) {
    fail("--max-narrow-changed-files must be an integer");
  }
  if (!["true", "false"].includes(options.allowAmbiguousFull)) {
    fail("--allow-ambiguous-full-escalation must be true or false");
  }
}

function validatePriorContextSurface(kind: string, surface: string): void {
  if (kind === "github-prior-threads" && surface !== "pr-review") {
    fail("github-prior-threads prior context is pr-review only");
  }
  if (kind === "branch-findings" && surface !== "branch-review") {
    fail("branch-findings prior context is branch-review only");
  }
}

async function requireRepoRoot(): Promise<void> {
  const gitTopLevel = (await git(["rev-parse", "--show-toplevel"])).trim();
  const physicalTopLevel = await realpath(gitTopLevel);
  const physicalCwd = await realpath(process.cwd());
  if (physicalTopLevel !== physicalCwd) {
    fail("review-artifacts.sh must run from the repository root");
  }
}

async function validateHeadShaCommit(headSha: string): Promise<void> {
  requireFlag("--head-sha", headSha);
  if (!isSha(headSha)) {
    fail("--head-sha must be a 40-character lowercase hex SHA");
  }
  if (!(await gitRefExists(`${headSha}^{commit}`))) {
    fail("--head-sha does not resolve to a commit");
  }
}

async function validateCurrentHead(headSha: string): Promise<void> {
  const currentHead = (await git(["rev-parse", "HEAD"])).trim();
  if (currentHead !== headSha) {
    fail("--head-sha must match current repository HEAD");
  }
}

async function assertReadableFile(label: string, file: string): Promise<void> {
  validateDirectChildPath(label, file);
  await assertEphemeralDirectory();
  const stat = await lstat(file).catch(() => null);
  if (stat === null) {
    fail(`${label} missing or not a regular file: ${file}`);
  }
  if (stat.isSymbolicLink()) {
    fail(`${label} must not be a symlink: ${file}`);
  }
  if (!stat.isFile()) {
    fail(`${label} missing or not a regular file: ${file}`);
  }
  try {
    await access(file, constants.R_OK);
  } catch {
    fail(`${label} missing or unreadable: ${file}`);
  }
}

async function assertWritableProviderScopeEvidenceTarget(
  file: string,
): Promise<void> {
  validateDirectChildPath("provider scope evidence", file);
  validateSuffix(
    "provider scope evidence",
    file,
    "-provider-scope-evidence.json",
  );
  await assertEphemeralDirectory();
  const target = await lstat(file).catch(() => null);
  if (target?.isSymbolicLink()) {
    fail(`provider scope evidence path must not be a symlink: ${file}`);
  }
  if (target !== null && !target.isFile()) {
    fail(
      `provider scope evidence path exists but is not a regular file: ${file}`,
    );
  }
}

async function assertReadableReviewBodyFile(file: string): Promise<void> {
  validateReviewBodyPath(file);
  await assertEphemeralDirectory();
  const stat = await lstat(file).catch(() => null);
  if (stat === null) {
    fail(`review body missing or not a regular file: ${file}`);
  }
  if (stat.isSymbolicLink()) {
    fail(`review body must not be a symlink: ${file}`);
  }
  if (!stat.isFile()) {
    fail(`review body missing or not a regular file: ${file}`);
  }
  try {
    await access(file, constants.R_OK);
  } catch {
    fail(`review body missing or unreadable: ${file}`);
  }
}

function validateDirectChildPath(label: string, file: string): void {
  if (file.length === 0) {
    fail(`${label} is required`);
  }
  if (file.includes("..")) {
    fail(`path traversal: ${file}`);
  }
  if (
    currentReviewAnalysis() === undefined &&
    file.startsWith(".ephemeral/") &&
    file.slice(".ephemeral/".length).includes("/")
  ) {
    fail(`nested ${label} path rejected: ${file}`);
  }
  if (!file.startsWith(".ephemeral/")) {
    fail(`${label} path validation failed: ${file}`);
  }
  try {
    requireReviewArtifactPath(file);
  } catch {
    fail(`${label} path validation failed: ${file}`);
  }
}

function validateReviewBodyPath(file: string): void {
  if (currentReviewAnalysis() !== undefined) requireReviewArtifactPath(file);
  if (file.length === 0) {
    fail("--review-body-file is required");
  }
  if (
    file.startsWith("/") ||
    file.includes("..") ||
    file.startsWith("./") ||
    file.includes("//") ||
    /^[A-Za-z]:/u.test(file) ||
    file.includes("\\")
  ) {
    fail(`review body path validation failed: ${file}`);
  }
  if (
    currentReviewAnalysis() === undefined &&
    file.startsWith(".ephemeral/") &&
    file.slice(".ephemeral/".length).includes("/")
  ) {
    fail(`nested review body path rejected: ${file}`);
  }
  if (
    !file.startsWith(".ephemeral/") &&
    !file.endsWith(".md") &&
    !file.endsWith(".markdown")
  ) {
    fail(`review body path validation failed: ${file}`);
  }
}

async function assertEphemeralDirectory(): Promise<void> {
  const stat = await lstat(".ephemeral").catch(() => undefined);
  if (stat?.isSymbolicLink()) {
    fail(".ephemeral must be a directory, not a symlink");
  }
}

function validateSuffix(label: string, file: string, suffix: string): void {
  if (!file.endsWith(suffix)) {
    fail(`${label} path validation failed: ${file}`);
  }
}

async function validateFindingsPathMatchesHead(
  findingsFile: string,
  headSha: string,
): Promise<void> {
  const expectedFindingsFile = await expectedFindingsPath(headSha);
  if (findingsFile !== expectedFindingsFile) {
    fail("findings path mismatch");
  }
}

async function expectedFindingsPath(headSha: string): Promise<string> {
  const rawBranch = (await git(["rev-parse", "--abbrev-ref", "HEAD"])).trim();
  const branchSlug =
    rawBranch === "HEAD" ? "detached" : slugBranchForFindings(rawBranch);
  return reviewArtifactPath(
    `.ephemeral/${branchSlug}-${headSha}-findings.json`,
  );
}

async function expectedProviderScopeEvidencePath(
  headSha: string,
): Promise<string> {
  const rawBranch = (await git(["rev-parse", "--abbrev-ref", "HEAD"])).trim();
  const branchSlug =
    rawBranch === "HEAD" ? "detached" : slugBranchForFindings(rawBranch);
  return reviewArtifactPath(
    `.ephemeral/${branchSlug}-${headSha}-provider-scope-evidence.json`,
  );
}

async function expectedProviderScopeCapturePath(
  headSha: string,
): Promise<string> {
  const rawBranch = (await git(["rev-parse", "--abbrev-ref", "HEAD"])).trim();
  const branchSlug =
    rawBranch === "HEAD" ? "detached" : slugBranchForFindings(rawBranch);
  return reviewArtifactPath(
    `.ephemeral/${branchSlug}-${headSha}-provider-scope-capture.json`,
  );
}

function slugBranchForFindings(branchName: string): string {
  const slug = branchName.replaceAll("/", "-").replace(/[^A-Za-z0-9._-]/gu, "");
  if (
    slug.length === 0 ||
    slug === "." ||
    slug === ".." ||
    slug.startsWith("-") ||
    slug.startsWith(".")
  ) {
    return "unnamed";
  }
  return slug;
}

async function readSingleJsonObject(
  file: string,
  failureMessage: string,
): Promise<JsonObject> {
  try {
    const parsed = JSON.parse(await readUtf8FileStrict(file)) as unknown;
    if (
      parsed === null ||
      typeof parsed !== "object" ||
      Array.isArray(parsed)
    ) {
      fail(failureMessage);
    }
    return parsed as JsonObject;
  } catch (err) {
    if (err instanceof ReviewArtifactsError) {
      throw err;
    }
    fail(failureMessage);
  }
}

async function readUtf8FileStrict(file: string): Promise<string> {
  return UTF8_DECODER.decode(await readFile(file));
}

async function changedFiles(range: string): Promise<string[]> {
  return parseGitChangedFilesZ(
    await gitRaw(["diff", "-z", "--name-only", range]),
  ).sort();
}

async function providerBoundChangedFiles(range: string): Promise<string[]> {
  return parseGitChangedFilesZ(
    await canonicalGitDiffMetadataRaw(["--name-only", "-z", range]),
  ).sort();
}

function languageHints(files: readonly string[]): string[] {
  return uniqueSorted(
    files
      .map((file) => /\.([A-Za-z0-9_+-]+)$/u.exec(file)?.[1])
      .filter((ext): ext is string => ext !== undefined)
      .map((ext) => ext.toLowerCase()),
  );
}

function projectedFindings(
  envelope: JsonObject,
  currentOnly = false,
): JsonObject[] {
  const overrides = new Map(
    ((envelope.presentation_overrides ?? []) as JsonObject[]).map((item) => [
      item.id,
      item,
    ]),
  );
  const seen = new Set<unknown>();
  const findings = currentOnly
    ? (arrayField(envelope, "findings") as JsonObject[])
    : allFindings(envelope);
  return findings.flatMap((finding) => {
    if (seen.has(finding.id)) return [];
    seen.add(finding.id);
    const override = overrides.get(finding.id);
    if (finding.critic === "INVALID" || override?.action === "drop") return [];
    const severity =
      override?.severity ??
      (finding.critic === "DOWNGRADE" ? "Nit" : finding.severity);
    const category = override?.category ?? finding.category;
    return [
      {
        ...finding,
        severity,
        category,
        body: `**${severity} | ${category}** — ${finding.why}\n\n**Recommendation:** ${finding.recommendation}`,
      },
    ];
  });
}

export function buildApprovedReviewPayload(input: {
  headSha: string;
  reviewEvent: string;
  reviewBody: string;
  findings: JsonObject;
}): JsonObject {
  validateFindingsEnvelopeSchema(input.findings);
  validateFindingsHead(input.findings, input.headSha);
  const counts = findingsCounts(input.findings);
  if (
    input.reviewEvent === "APPROVE" &&
    (counts.incompleteTopicalCount > 0 ||
      counts.blockerCount > 0 ||
      projectedFindings(input.findings, true).some(
        (finding) => finding.severity === "Blocking",
      ) ||
      projectedFindings(input.findings).some(
        (finding) =>
          finding.anchor === "out-of-diff" && finding.severity === "Blocking",
      ))
  )
    fail("incomplete or blocking review cannot approve");
  let reviewBody = stripTrailingNewlines(input.reviewBody);
  const outOfDiffBodies = projectedFindings(input.findings)
    .filter(
      (finding) =>
        finding.critic !== "INVALID" &&
        stringField(finding, "anchor") === "out-of-diff",
    )
    .map((finding) => stringField(finding, "body"));
  if (outOfDiffBodies.length > 0) {
    const outOfDiff = `## Out-of-diff Findings\n\n${outOfDiffBodies.join(
      "\n\n",
    )}`;
    reviewBody =
      reviewBody.length > 0 ? `${reviewBody}\n\n${outOfDiff}` : outOfDiff;
  }

  return {
    commit_id: input.headSha,
    event: input.reviewEvent,
    body: reviewBody,
    comments: projectedFindings(input.findings, true)
      .filter(
        (finding) =>
          finding.critic !== "INVALID" &&
          ["natural", "missing-file"].includes(stringField(finding, "anchor")),
      )
      .map((finding) => {
        const anchor = stringField(finding, "anchor");
        const comment: JsonObject = {
          path: stringField(finding, "path"),
          line: numberField(finding, "line"),
          side: "RIGHT",
          body:
            anchor === "missing-file"
              ? `Missing-file finding (no natural anchor — see body):\n\n${stringField(finding, "body")}`
              : stringField(finding, "body"),
        };
        const startLine = nullableNumberField(finding, "start_line");
        if (startLine !== null) {
          comment.start_line = startLine;
          comment.start_side = "RIGHT";
        }
        return comment;
      }),
  };
}

function gitExecutionRange(publicRange: string, headSha: string): string {
  if (publicRange.endsWith("...HEAD")) {
    return `${publicRange.slice(0, -4)}${headSha}`;
  }
  if (publicRange.endsWith("..HEAD")) {
    return `${publicRange.slice(0, -4)}${headSha}`;
  }
  return publicRange;
}

async function requireRangeExists(range: string): Promise<void> {
  if (!(await gitDiffRangeExists(range))) {
    fail("review range does not resolve");
  }
}

async function requireRangeExistsForSurface(
  surface: string,
  range: string,
): Promise<void> {
  if (surface === "pr-review") {
    await requireProviderBoundRangeExists(range);
    return;
  }
  await requireRangeExists(range);
}

async function diffHunkForFileLine(
  range: string,
  file: string,
  line: number,
): Promise<number | null> {
  if (!isRepoPath(file) || !isPositiveInteger(line)) {
    fail("findings envelope validation failed");
  }
  const diff = (await canonicalGitDiffRaw(range, [file])).toString("utf8");
  return diffHunkForLine(diff, line);
}

export function diffHunkForLine(diff: string, line: number): number | null {
  let hunk = 0;
  for (const diffLine of diff.split("\n")) {
    if (!diffLine.startsWith("@@ ")) {
      continue;
    }
    hunk += 1;
    const match = /\+([0-9]+)(?:,([0-9]+))?/u.exec(diffLine);
    if (!match) {
      continue;
    }
    const start = Number(match[1]);
    const count = match[2] === undefined ? 1 : Number(match[2]);
    if (count === 0) {
      continue;
    }
    const end = start + count - 1;
    if (line >= start && line <= end) {
      return hunk;
    }
  }
  return null;
}

function stripTrailingNewlines(value: string): string {
  return value.replace(/\n+$/u, "");
}

async function git(args: readonly string[]): Promise<string> {
  try {
    const { stdout } = await runGit(args, { cwd: process.cwd() });
    return stdout;
  } catch {
    fail(
      args[0] === "rev-parse"
        ? "failed to determine git repository root"
        : "git command failed",
    );
  }
}

async function gitRaw(args: readonly string[]): Promise<Buffer> {
  try {
    const { stdout } = await runGitRaw(args, { cwd: process.cwd() });
    return stdout;
  } catch {
    fail("git command failed");
  }
}

async function gitRefExists(ref: string): Promise<boolean> {
  return (await gitStatus(["cat-file", "-e", ref])) === 0;
}

async function gitMergeBaseIsAncestor(
  ancestor: string,
  descendant: string,
): Promise<boolean> {
  return (
    (await gitStatus(["merge-base", "--is-ancestor", ancestor, descendant])) ===
    0
  );
}

async function gitDiffRangeExists(range: string): Promise<boolean> {
  const status = await gitStatus(["diff", "--quiet", range]);
  return status <= 1;
}

async function gitStatus(args: readonly string[]): Promise<number> {
  return runGitStatus(args, { cwd: process.cwd() });
}

function validatePattern(label: string, pattern: string): void {
  if (pattern.length === 0) {
    return;
  }
  try {
    new RegExp(toJavaScriptRegex(pattern));
  } catch {
    fail(`${label} must be a valid extended regular expression`);
  }
}

function anyPathMatches(files: readonly string[], pattern: string): boolean {
  if (pattern.length === 0) {
    return false;
  }
  const regex = new RegExp(toJavaScriptRegex(pattern));
  return files.some((file) => regex.test(file));
}

function toJavaScriptRegex(pattern: string): string {
  return pattern
    .replace(/\\</gu, "\\b")
    .replace(/\\>/gu, "\\b")
    .replace(/\[:alnum:\]/gu, "A-Za-z0-9")
    .replace(/\[:alpha:\]/gu, "A-Za-z")
    .replace(/\[:blank:\]/gu, " \\t")
    .replace(/\[:cntrl:\]/gu, "\\x00-\\x1F\\x7F")
    .replace(/\[:digit:\]/gu, "0-9")
    .replace(/\[:graph:\]/gu, "\\x21-\\x7E")
    .replace(/\[:lower:\]/gu, "a-z")
    .replace(/\[:print:\]/gu, "\\x20-\\x7E")
    .replace(/\[:punct:\]/gu, "!\"#$%&'()*+,\\-./:;<=>?@[\\\\\\]^_`{|}~")
    .replace(/\[:space:\]/gu, "\\s")
    .replace(/\[:upper:\]/gu, "A-Z")
    .replace(/\[:xdigit:\]/gu, "A-Fa-f0-9");
}

function rejectUnknownEscalationReasons(reasons: readonly string[]): void {
  if (!reasons.every((reason) => KNOWN_ESCALATION_REASONS.has(reason))) {
    fail("unknown escalation reason");
  }
}

function reasonPresent(reasons: readonly string[], reason: string): boolean {
  return reasons.includes(reason);
}

function isPriorThread(value: unknown): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const thread = value as JsonObject;
  return (
    hasExactKeys(thread, [
      "thread_id",
      "is_resolved",
      "is_outdated",
      "path",
      "line",
      "original_line",
      "start_line",
      "original_start_line",
      "classification",
      "model_context",
      "staleness_reason",
      "comments",
      "summary",
    ]) &&
    isGithubNodeId(thread.thread_id) &&
    typeof thread.is_resolved === "boolean" &&
    typeof thread.is_outdated === "boolean" &&
    isRepoPath(thread.path) &&
    isNullablePositiveInteger(thread.line) &&
    isNullablePositiveInteger(thread.original_line) &&
    isNullablePositiveInteger(thread.start_line) &&
    isNullablePositiveInteger(thread.original_start_line) &&
    [
      "actionable",
      "resolved",
      "outdated",
      "bot-boilerplate",
      "review-request",
      "reaction-only",
      "conversation",
      "unknown",
    ].includes(String(thread.classification)) &&
    ["include", "summarize", "drop"].includes(String(thread.model_context)) &&
    typeof thread.staleness_reason === "string" &&
    Array.isArray(thread.comments) &&
    thread.comments.every(isPriorComment) &&
    typeof thread.summary === "string"
  );
}

function isPriorComment(value: unknown): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const comment = value as JsonObject;
  const allowed = [
    "author",
    "author_association",
    "created_at",
    "updated_at",
    "body",
    "is_bot",
    "minimized_reason",
  ];
  return (
    Object.keys(comment).every((key) => allowed.includes(key)) &&
    typeof comment.author === "string" &&
    comment.author.length > 0 &&
    (comment.author_association === undefined ||
      comment.author_association === null ||
      (typeof comment.author_association === "string" &&
        comment.author_association.length > 0)) &&
    typeof comment.created_at === "string" &&
    typeof comment.updated_at === "string" &&
    typeof comment.body === "string" &&
    typeof comment.is_bot === "boolean" &&
    (comment.minimized_reason === undefined ||
      comment.minimized_reason === null ||
      typeof comment.minimized_reason === "string")
  );
}

function isDroppedThread(value: unknown): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const dropped = value as JsonObject;
  return (
    hasExactKeys(dropped, ["thread_id", "classification", "reason"]) &&
    isGithubNodeId(dropped.thread_id) &&
    [
      "resolved",
      "outdated",
      "bot-boilerplate",
      "review-request",
      "reaction-only",
      "conversation",
      "unknown",
    ].includes(String(dropped.classification)) &&
    typeof dropped.reason === "string" &&
    dropped.reason.length > 0
  );
}

function isFinding(value: unknown): value is JsonObject {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const finding = value as JsonObject;
  const startLine = nullableNumberField(finding, "start_line");
  const line = typeof finding.line === "number" ? finding.line : null;
  return (
    isRepoPath(finding.path) &&
    isPositiveInteger(finding.line) &&
    (finding.start_line === undefined ||
      finding.start_line === null ||
      isPositiveInteger(finding.start_line)) &&
    ["Blocking", "Nit"].includes(String(finding.severity)) &&
    [
      "Logic",
      "Safety",
      "Architecture",
      "Tests",
      "Maintainability",
      "Documentation",
      "Contracts",
    ].includes(String(finding.category)) &&
    (finding.severity === "Nit"
      ? finding.critic === null
      : finding.critic === undefined ||
        finding.critic === null ||
        ["VALID", "INVALID", "DOWNGRADE"].includes(String(finding.critic))) &&
    ["natural", "missing-file", "out-of-diff"].includes(
      String(finding.anchor),
    ) &&
    typeof finding.why === "string" &&
    typeof finding.recommendation === "string" &&
    typeof finding.body === "string" &&
    (startLine === null || (line !== null && startLine <= line))
  );
}

function isValidTimestamp(value: string): boolean {
  const match =
    /^([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{2}):([0-9]{2}):([0-9]{2})(?:\.[0-9]+)?Z$/u.exec(
      value,
    );
  if (!match) {
    return false;
  }
  const [, yearText, monthText, dayText, hourText, minuteText, secondText] =
    match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const second = Number(secondText);
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return (
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= daysInMonth &&
    hour >= 0 &&
    hour <= 23 &&
    minute >= 0 &&
    minute <= 59 &&
    second >= 0 &&
    second <= 59
  );
}

function isRepoPath(value: unknown): value is string {
  return isRepoPathIdentity(value);
}

function isSafeRiskSignalRepoPath(value: string): boolean {
  return (
    isRepoPath(value) &&
    !value.startsWith("./") &&
    !value.includes("\\") &&
    !/^[A-Za-z]:/u.test(value)
  );
}

function isDirectEphemeralPath(value: string): boolean {
  try {
    requireReviewArtifactPath(value);
    return !value.includes("..");
  } catch {
    return false;
  }
}

function isGithubNodeId(value: unknown): boolean {
  return typeof value === "string" && /^[A-Za-z0-9_+=/-]+$/u.test(value);
}

function isSha(value: string): boolean {
  return /^[0-9a-f]{40}$/u.test(value);
}

function isSha256(value: string): boolean {
  return /^[0-9a-f]{64}$/u.test(value);
}

function isApprovalTerminalState(
  value: string,
): value is ApprovalTerminalState {
  return ["approved", "approved_with_nits", "blocked", "invalid"].includes(
    value,
  );
}

function isNullableSha(value: unknown): boolean {
  return value === null || (typeof value === "string" && isSha(value));
}

function isNonNegativeInteger(value: unknown): boolean {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isPositiveInteger(value: unknown): boolean {
  return typeof value === "number" && Number.isInteger(value) && value >= 1;
}

function isNullablePositiveInteger(value: unknown): boolean {
  return value === null || isPositiveInteger(value);
}

function requireFlag(label: string, value: string): void {
  if (value.length === 0) {
    fail(`${label} is required`);
  }
}

function stringField(object: JsonObject, key: string): string {
  const value = object[key];
  if (typeof value !== "string") {
    fail("runtime validation failed");
  }
  return value;
}

function nullableStringField(object: JsonObject, key: string): string | null {
  const value = object[key];
  if (value === null) {
    return null;
  }
  if (typeof value !== "string") {
    fail("runtime validation failed");
  }
  return value;
}

function numberField(object: JsonObject, key: string): number {
  const value = object[key];
  if (typeof value !== "number") {
    fail("runtime validation failed");
  }
  return value;
}

function nullableNumberField(object: JsonObject, key: string): number | null {
  const value = object[key];
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== "number") {
    fail("runtime validation failed");
  }
  return value;
}

function booleanField(object: JsonObject, key: string): boolean {
  const value = object[key];
  if (typeof value !== "boolean") {
    fail("runtime validation failed");
  }
  return value;
}

function objectField(object: JsonObject, key: string): JsonObject {
  const value = object[key];
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    fail("runtime validation failed");
  }
  return value as JsonObject;
}

function arrayField(object: JsonObject, key: string): unknown[] {
  const value = object[key];
  if (!Array.isArray(value)) {
    fail("runtime validation failed");
  }
  return value;
}

function stringArrayField(object: JsonObject, key: string): string[] {
  const value = arrayField(object, key);
  if (!value.every((item) => typeof item === "string")) {
    fail("runtime validation failed");
  }
  return [...(value as string[])];
}

function hasExactKeys(object: JsonObject, keys: readonly string[]): boolean {
  const actual = Object.keys(object).sort();
  const expected = [...keys].sort();
  return jsonEqual(actual, expected);
}

function uniqueSorted(values: readonly string[]): string[] {
  return [...new Set(values)].sort();
}

function jsonEqual(left: unknown, right: unknown): boolean {
  if (left === right) {
    return true;
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((value, index) => jsonEqual(value, right[index]))
    );
  }
  if (
    left !== null &&
    right !== null &&
    typeof left === "object" &&
    typeof right === "object"
  ) {
    const leftObject = left as Record<string, unknown>;
    const rightObject = right as Record<string, unknown>;
    const leftKeys = Object.keys(leftObject).sort();
    const rightKeys = Object.keys(rightObject).sort();
    return (
      jsonEqual(leftKeys, rightKeys) &&
      leftKeys.every((key) => jsonEqual(leftObject[key], rightObject[key]))
    );
  }
  return false;
}

function setEquals<T>(left: ReadonlySet<T>, right: ReadonlySet<T>): boolean {
  return left.size === right.size && [...left].every((item) => right.has(item));
}

function ok(stdout: string): RuntimeCommandOutcome {
  return { exitCode: 0, stdout, stderr: "" };
}

function fail(message: string): never {
  throw new ReviewArtifactsError(message);
}

class ReviewArtifactsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReviewArtifactsError";
  }
}
