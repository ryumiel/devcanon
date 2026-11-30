import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);
const usageDocument = path.join(
  process.cwd(),
  "skills/play-review/references/review-artifacts-usage.md",
);

async function readPowerShellBlock(): Promise<string> {
  const usage = await readFile(usageDocument, "utf8");
  const powershellBlock = usage.match(
    /```powershell[ \t]*\r?\n([\s\S]*?)\r?\n```/u,
  )?.[1];
  expect(powershellBlock).toBeDefined();
  return powershellBlock ?? "";
}

describe("review-artifacts usage contract", () => {
  it("documents Phase 7 inputs and routes both operations through verified Bash", async () => {
    const powershellBlock = await readPowerShellBlock();

    expect(powershellBlock).not.toContain("<operation>");
    for (const input of [
      "HEAD_SHA",
      "FINDINGS_FILE",
      "JUDGMENT_REQUIRED_FINDING_INDEXES",
    ]) {
      expect(powershellBlock).toMatch(
        new RegExp(`^\\s*\\$env:${input}\\s*=`, "mu"),
      );
    }
    expect(powershellBlock).toMatch(
      /^\s*\$VerifiedBash\s*=[^\r\n]*\bresolve-bash\.mjs\b/mu,
    );
    for (const operation of ["validate-findings", "prepare-judgment-nits"]) {
      expect(powershellBlock).toMatch(
        new RegExp(
          String.raw`^\s*&\s+\$VerifiedBash\b[^\r\n]*\bscripts[/\\]review-artifacts\.sh(?=[\t "')]|$)[^\r\n]*[ \t]["']?${operation}["']?(?=[ \t\r\n]|$)`,
          "mu",
        ),
      );
    }
    expect(powershellBlock).not.toMatch(
      /(?:^|\n)\s*(?:&\s*)?bash(?:\.exe)?\b/iu,
    );
  });

  it.runIf(process.platform === "win32")(
    "parses the documented native PowerShell block without syntax errors",
    async () => {
      const powershellBlock = await readPowerShellBlock();
      await expect(
        execFileAsync(
          "powershell.exe",
          [
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "$tokens = $null; $errors = $null; [void][System.Management.Automation.Language.Parser]::ParseInput($env:DEVCANON_REVIEW_ARTIFACTS_EXAMPLE, [ref]$tokens, [ref]$errors); if ($errors.Count -gt 0) { $errors | ForEach-Object { [Console]::Error.WriteLine($_.Message) }; exit 1 }",
          ],
          {
            env: {
              ...process.env,
              DEVCANON_REVIEW_ARTIFACTS_EXAMPLE: powershellBlock,
            },
          },
        ),
      ).resolves.toMatchObject({ stderr: "" });
    },
  );
});
