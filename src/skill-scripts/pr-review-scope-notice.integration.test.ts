import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { parseMarkdownStructure } from "../utils/markdown-structure.js";

const execFileAsync = promisify(execFile);
const sourceSkill = path.join(process.cwd(), "skills/pr-review/SKILL.md");
const helperScript = path.join(
  process.cwd(),
  "skills/pr-review/scripts/prior-thread-artifacts.sh",
);
const source = await readFile(sourceSkill, "utf8");
const scopeNoticeRange = parseMarkdownStructure(source)
  .blockCodeRanges()
  .find(({ start, end }) =>
    source.slice(start, end).includes("render-scope-notice"),
  );
if (!scopeNoticeRange) throw new Error("Missing documented scope notice block");
const scopeNoticeBlockEnd = scopeNoticeRange.end;
const scopeNoticeCommands = source
  .slice(scopeNoticeRange.start, scopeNoticeBlockEnd)
  .trimEnd()
  .split(/\r?\n/u)
  .slice(1, -1);

const createdRoots: string[] = [];

afterEach(async () => {
  await Promise.all(
    createdRoots
      .splice(0)
      .map((root) => rm(root, { recursive: true, force: true })),
  );
});

async function runScopeNotice(
  artifact: string | undefined,
  validation: "valid" | "bad-handoff" | "stale-head" = "valid",
): Promise<{ status: number; stdout: string; stderr: string }> {
  const root = await mkdtemp(
    path.join(os.tmpdir(), "devcanon-pr-scope-notice-"),
  );
  createdRoots.push(root);
  const script = path.join(root, "scope-notice.sh");
  const bin = path.join(root, "bin");
  const handoffHelper = path.join(root, "handoff.sh");
  await mkdir(bin);
  await Promise.all([
    writeFile(
      script,
      [
        "#!/usr/bin/env bash",
        "set -euo pipefail",
        ...scopeNoticeCommands,
        'printf "PLAY_REVIEW_CONTINUATION\\n"',
        "",
      ].join("\n"),
    ),
    writeFile(
      handoffHelper,
      'test "$1" = validate-handoff && test "$PROBE_HANDOFF" = valid\n',
    ),
    writeFile(
      path.join(bin, "git"),
      '#!/usr/bin/env bash\ntest "$*" = "rev-parse HEAD" && printf "%s\\n" "$PROBE_HEAD"\n',
      { mode: 0o755 },
    ),
  ]);

  try {
    const env = {
      ...process.env,
      PATH: [bin, process.env.PATH].join(path.delimiter),
      WORKING_DIRECTORY: root,
      PR_REVIEW_MANIFEST_HELPER: handoffHelper,
      PR_REVIEW_ARTIFACT_HELPER: helperScript,
      REVIEW_HANDOFF_FILE: "handoff.json",
      PR_NUMBER: "1",
      REVIEW_HEAD_SHA: "review-head",
      REVIEW_SCOPE_DECISION_FILE: artifact ?? "",
      PROBE_HEAD: validation === "stale-head" ? "current-head" : "review-head",
      PROBE_HANDOFF: validation === "bad-handoff" ? "invalid" : "valid",
    };
    const { stdout, stderr } = await execFileAsync("bash", [script], {
      cwd: root,
      env,
    });
    return { status: 0, stdout, stderr };
  } catch (error) {
    const result = error as NodeJS.ErrnoException & {
      stdout?: string;
      stderr?: string;
    };
    return {
      status: typeof result.code === "number" ? result.code : 1,
      stdout: result.stdout ?? "",
      stderr: result.stderr ?? "",
    };
  }
}

async function writeScopeArtifact(value: unknown): Promise<string> {
  const root = await mkdtemp(
    path.join(os.tmpdir(), "devcanon-pr-scope-artifact-"),
  );
  createdRoots.push(root);
  const file = path.join(root, "scope-decision.json");
  await writeFile(file, JSON.stringify(value));
  return file;
}

describe("pr-review Phase 4 scope notice", () => {
  it.each([
    ["initial", false, ["src/one.ts", "docs/two.md"], "initial", "full"],
    ["follow-up", false, ["src/one.ts"], "follow-up", "full"],
    ["follow-up", true, ["src/one.ts", "src/two.ts"], "follow-up", "narrow"],
  ])(
    "reports %s/%s scope without exposing changed-file text",
    async (mode, isFollowupNarrow, changedFiles, expectedMode, selection) => {
      const hostileFile = "src/$() ; untrusted changed-file text.md";
      const artifact = await writeScopeArtifact({
        mode,
        is_followup_narrow: isFollowupNarrow,
        changed_files: [...changedFiles, hostileFile],
      });

      const result = await runScopeNotice(artifact);

      expect(result).toEqual({
        status: 0,
        stdout: `PR review scope: mode=${expectedMode}, selection=${selection}, selected files=${changedFiles.length + 1}. Review is continuing.\nPLAY_REVIEW_CONTINUATION\n`,
        stderr: "",
      });
      expect(result.stdout).not.toContain(hostileFile);
    },
  );

  it("stops before continuation when the artifact is unavailable or malformed", async () => {
    const root = await mkdtemp(
      path.join(os.tmpdir(), "devcanon-pr-scope-invalid-"),
    );
    createdRoots.push(root);
    const unreadable = path.join(root, "unreadable");
    await mkdir(unreadable);
    const malformed = path.join(root, "malformed.json");
    await writeFile(malformed, "{");
    const valid = {
      mode: "follow-up",
      is_followup_narrow: false,
      changed_files: [],
    };
    const invalidArtifacts = [
      undefined,
      unreadable,
      malformed,
      await writeScopeArtifact({ ...valid, mode: "other" }),
      await writeScopeArtifact({
        ...valid,
        mode: "initial",
        is_followup_narrow: true,
      }),
      await writeScopeArtifact({ ...valid, is_followup_narrow: "false" }),
      await writeScopeArtifact({ ...valid, changed_files: "src/app.ts" }),
      await writeScopeArtifact({ ...valid, changed_files: [1] }),
      await writeScopeArtifact({
        is_followup_narrow: false,
        changed_files: [],
      }),
      await writeScopeArtifact({ mode: "follow-up", changed_files: [] }),
      await writeScopeArtifact({
        mode: "follow-up",
        is_followup_narrow: false,
      }),
    ];

    for (const artifact of invalidArtifacts) {
      const result = await runScopeNotice(artifact);
      expect(result.status).not.toBe(0);
      expect(result.stdout).toBe("");
      expect(result.stdout).not.toContain("PLAY_REVIEW_CONTINUATION");
    }
  });

  it("places the scope notice before the manifest-backed handoff inputs", () => {
    const fields = [
      ...source.matchAll(
        /^[ \t]*[-+*][ \t]+`(working_directory|full_pr_diff_range)`[ \t]*[:=]/gmu,
      ),
    ];
    for (const field of ["working_directory", "full_pr_diff_range"]) {
      const location = fields.find((match) => match[1] === field)?.index ?? -1;
      expect(location, field).toBeGreaterThan(scopeNoticeBlockEnd);
    }
  });

  it.each(["bad-handoff", "stale-head"] as const)(
    "stops before the documented scope notice on %s",
    async (validation) => {
      const artifact = await writeScopeArtifact({
        mode: "initial",
        is_followup_narrow: false,
        changed_files: ["src/one.ts"],
      });
      const { status, stdout } = await runScopeNotice(artifact, validation);

      expect(status).not.toBe(0);
      expect(stdout).toBe("");
    },
  );
});
