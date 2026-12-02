import { fileURLToPath } from "node:url";

const leases = "src/runtime/pr-review-leases.test.ts";
const immutability = "src/runtime/source-immutability.test.ts";
const required = [
  [
    "src/__test-helpers__/pr-review-command-harness.test.ts",
    /PR-review command harness/,
  ],
  [
    leases,
    /rejects stale or mismatched gated result evidence: stale-timestamp$/,
  ],
  [
    leases,
    /rejects stale or mismatched gated result evidence: presentation-mismatch$/,
  ],
  [
    "src/runtime/pr-review-manifests.test.ts",
    /requires explicit provider evidence input for adapter scope validation$/,
  ],
  [
    immutability,
    /rejects noncanonical retained fingerprint path \.\.\/outside before verify or cleanup deletion$/,
  ],
  [
    immutability,
    /rejects noncanonical retained fingerprint path \/absolute before verify or cleanup deletion$/,
  ],
];

export function windowsPrReviewArguments() {
  return [
    "run",
    "--project",
    "unit",
    "--testTimeout",
    "12000",
    "--no-file-parallelism",
    ...new Set(required.map(([file]) => file)),
    "--testNamePattern",
    required.map(([, test]) => test.source).join("|"),
    "--reporter",
    "default",
    "--reporter",
    "hanging-process",
    "--reporter",
    fileURLToPath(import.meta.url),
  ];
}

export default class WindowsPrReviewReporter {
  onTestRunEnd(modules, _errors, outcome) {
    if (outcome !== "passed") return;
    for (const [file, name] of required) {
      const module = modules.find(({ moduleId }) =>
        moduleId.replaceAll("\\", "/").endsWith(`/${file}`),
      );
      const passed = module
        ? Array.from(module.children.allTests("passed"))
        : [];
      if (!passed.some(({ fullName }) => name.test(fullName))) {
        console.error(
          `Required Windows PR-review regression did not pass: ${file} ${name}`,
        );
        process.exitCode = 1;
      }
    }
  }
}
