#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { getRequestedMarkdownFiles } from "./select-markdown-files.mjs";

const mode = process.argv.includes("--write") ? "--write" : "--check";
const files = getRequestedMarkdownFiles(process.argv.slice(2));

if (files.length === 0) {
  process.exit(0);
}

const prettier = fileURLToPath(
  import.meta.resolve("prettier/bin/prettier.cjs"),
);
// Leave room for the executable and Windows argument quoting under CreateProcess's limit.
const argumentBudget = 24_000;
let batch = [];
let batchLength = 0;
for (const file of files) {
  const argumentLength = file.length * 2 + 3;
  if (batch.length > 0 && batchLength + argumentLength > argumentBudget) {
    runPrettier(batch);
    batch = [];
    batchLength = 0;
  }
  batch.push(file);
  batchLength += argumentLength;
}
runPrettier(batch);

function runPrettier(files) {
  const result = spawnSync(process.execPath, [prettier, mode, "--", ...files], {
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  process.exitCode = Math.max(process.exitCode ?? 0, result.status ?? 1);
}
