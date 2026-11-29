#!/usr/bin/env node

import { main as markdownlint } from "markdownlint-cli2";
import { getRequestedMarkdownFiles } from "./select-markdown-files.mjs";

const files = getRequestedMarkdownFiles(process.argv.slice(2));

if (files.length === 0) {
  process.exit(0);
}

try {
  process.exitCode = await markdownlint({
    argv: files,
    logMessage: console.log,
    logError: console.error,
    allowStdin: true,
  });
} catch (error) {
  console.error(error);
  process.exitCode = 2;
}
