import path from "node:path";
import { markdownLinkTargets } from "./skill-contracts.js";

export type CatalogRow = {
  helperId: string;
  role: string;
  owningSkill: string;
  executable: string;
  usageDocument: string;
};

export function parsePublicHelperCatalog(markdown: string): CatalogRow[] {
  const lines = markdown.split("\n");
  const headerIndex = lines.findIndex((line) =>
    equalCells(line, [
      "Helper ID",
      "Role",
      "Owning skill",
      "Executable",
      "Usage contract",
    ]),
  );
  if (headerIndex < 0)
    throw new Error("public helper catalog header is missing");

  const rows: CatalogRow[] = [];
  for (const line of lines.slice(headerIndex + 2)) {
    if (!line.startsWith("|")) break;
    const cells = line
      .split("|")
      .slice(1, -1)
      .map((cell) => cell.trim());
    if (cells.length !== 5)
      throw new Error("public helper catalog rows require five fields");
    rows.push({
      helperId: cells[0],
      role: cells[1],
      owningSkill: cells[2],
      executable: catalogRelativeTarget(markdownLinkTarget(cells[3])),
      usageDocument: catalogRelativeTarget(markdownLinkTarget(cells[4])),
    });
  }
  if (rows.length === 0) throw new Error("public helper catalog is empty");
  validateRows(rows);
  return rows;
}

function equalCells(line: string, expected: readonly string[]): boolean {
  return (
    line.startsWith("|") &&
    line
      .split("|")
      .slice(1, -1)
      .map((cell) => cell.trim())
      .every((cell, index) => cell === expected[index]) &&
    line.split("|").length - 2 === expected.length
  );
}

function catalogRelativeTarget(target: string): string {
  return path.posix.normalize(path.posix.join("contracts", target));
}

function markdownLinkTarget(value: string): string {
  const targets = markdownLinkTargets(value);
  if (targets.length !== 1)
    throw new Error(`expected a Markdown link, got: ${value}`);
  return targets[0];
}

export function validateRows(rows: readonly CatalogRow[]): void {
  const helperIds = new Set<string>();
  const executablePaths = new Set<string>();
  for (const row of rows) {
    if (
      !row.helperId ||
      !row.role ||
      !row.owningSkill ||
      !row.executable ||
      !row.usageDocument
    ) {
      throw new Error(
        "public helper catalog rows require five non-empty fields",
      );
    }
    if (helperIds.has(row.helperId))
      throw new Error(`duplicate helper ID: ${row.helperId}`);
    if (executablePaths.has(row.executable))
      throw new Error(`duplicate executable path: ${row.executable}`);
    helperIds.add(row.helperId);
    executablePaths.add(row.executable);

    const [skill, stem] = row.helperId.split("/");
    if (!skill || !stem || row.helperId !== `${skill}/${stem}`)
      throw new Error(`invalid helper ID: ${row.helperId}`);
    if (!row.executable.startsWith(`skills/${skill}/scripts/${stem}.`))
      throw new Error(`executable owner mismatch: ${row.executable}`);
    if (row.owningSkill !== skill)
      throw new Error(`owning skill mismatch: ${row.owningSkill}`);
    if (row.usageDocument !== `skills/${skill}/references/${stem}-usage.md`) {
      throw new Error(`usage document owner mismatch: ${row.usageDocument}`);
    }
  }
}
