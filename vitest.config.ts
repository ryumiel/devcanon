import { defineConfig } from "vitest/config";

const unitTestTimeout = 10000;
const integrationTestTimeout = process.platform === "win32" ? 60000 : 30000;
const windowsHelperIntegrationTestTimeout =
  process.platform === "win32" ? 60000 : 30000;
const teardownTimeout = 10000;
const slowTestThreshold = 1000;
const runtimeBuildIntegrationIncludes = [
  "src/cli/packaged-runtime.integration.test.ts",
  "src/runtime-build/reproducibility.integration.test.ts",
  "src/runtime/check-runtime-build.test.ts",
];
const renderInstallIntegrationIncludes = [
  "src/config/*.integration.test.ts",
  "src/diff/*.integration.test.ts",
  "src/install/*.integration.test.ts",
  "src/render/*.integration.test.ts",
  "src/utils/*.integration.test.ts",
  "src/validate/*.integration.test.ts",
];
const windowsHelperIntegrationIncludes = [
  // Cleanup custody relies on physical Git registrations and nested repositories.
  "src/runtime/cleanup-git.integration.test.ts",
  "src/runtime/targeted-workspace-cleanup.integration.test.ts",
  "src/runtime/source-immutability-git.integration.test.ts",
  // Runtime helpers normalize Windows paths and exercise shell-backed adapters.
  "src/skill-scripts/devcanon-runtime-*.integration.test.ts",
  // Issue worktree setup validates Windows worktree path and shell behavior.
  "src/skill-scripts/issue-worktree-setup.integration.test.ts",
  // Native helper coverage keeps the Node worktree adapter in the Windows lane.
  "src/skill-scripts/issue-worktree-setup-windows-helper.integration.test.ts",
  // Issue priming canonical helpers must ignore ambient Bash on native Windows.
  "src/skill-scripts/issue-priming-native-helpers.integration.test.ts",
  "src/skill-scripts/issue-priming-phase-artifacts-helper.integration.test.ts",
  // POSIX adapters use a verified Git-for-Windows Bash, never ambient bash.exe.
  "src/skill-scripts/issue-priming-posix-adapters.integration.test.ts",
  // PR merge cleanup/preflight helpers exercise Windows worktree and PATH handling.
  "src/skill-scripts/pr-merge-worktree-helpers.integration.test.ts",
  // Review manifest helpers validate Windows-aware path normalization and repo roots.
  "src/skill-scripts/pr-review-manifests-helper.integration.test.ts",
  ...(process.platform === "win32"
    ? ["src/cli/setup-cli.integration.test.ts"]
    : []),
];
export default defineConfig({
  test: {
    globals: false,
    maxWorkers: process.env.CI ? undefined : 2,
    passWithNoTests: false,
    testTimeout: unitTestTimeout,
    hookTimeout: unitTestTimeout,
    teardownTimeout,
    slowTestThreshold,
    // Adds stack traces only when Vitest cannot terminate; normal output stays default.
    reporters: ["default", "hanging-process"],
    projects: [
      {
        test: {
          name: "unit",
          include: ["src/**/*.test.ts", "src/**/*.spec.ts"],
          exclude: ["src/**/*.integration.test.ts", ...runtimeBuildIntegrationIncludes],
          testTimeout: unitTestTimeout,
          hookTimeout: unitTestTimeout,
          teardownTimeout,
          slowTestThreshold,
        },
      },
      {
        test: {
          name: "integration-posix",
          include: ["src/**/*.integration.test.ts"],
          exclude: [
            ...runtimeBuildIntegrationIncludes,
            ...renderInstallIntegrationIncludes,
            ...windowsHelperIntegrationIncludes,
          ],
          testTimeout: integrationTestTimeout,
          hookTimeout: integrationTestTimeout,
          teardownTimeout,
          slowTestThreshold,
        },
      },
      {
        test: {
          name: "integration-runtime-build",
          include: runtimeBuildIntegrationIncludes,
          testTimeout: integrationTestTimeout,
          hookTimeout: integrationTestTimeout,
          teardownTimeout,
          slowTestThreshold,
        },
      },
      {
        test: {
          name: "integration-render-install",
          include: renderInstallIntegrationIncludes,
          testTimeout: integrationTestTimeout,
          hookTimeout: integrationTestTimeout,
          teardownTimeout,
          slowTestThreshold,
        },
      },
      {
        test: {
          name: "integration-windows-helper",
          include: windowsHelperIntegrationIncludes,
          testTimeout: windowsHelperIntegrationTestTimeout,
          hookTimeout: windowsHelperIntegrationTestTimeout,
          teardownTimeout,
          slowTestThreshold,
        },
      },
    ],
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      exclude: ["src/**/*.test.ts", "src/**/*.spec.ts"],
    },
  },
});
