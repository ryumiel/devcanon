import { execFile } from "node:child_process";
import { readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { Manifest, ResolvedConfig } from "../../config/schema.js";
import {
  hashDevcanonRuntimePayload,
  verifyManagedOutputIdentity,
} from "../../install/identity.js";
import { normalizeManifestIdentity } from "../../install/manifest-identity.js";
import { runResolveBashCommand } from "../../runtime/bash.js";
import {
  RUNTIME_ENTRYPOINT,
  bundledDevcanonRuntimeDir,
  devcanonRuntimeDir,
} from "../../validate/devcanon-runtime.js";
import { DEVCANON_RUNTIME_SKILL_NAME } from "../../validate/skills.js";

const run = promisify(execFile);

// Start at the logical skills home. A physical fallback cannot establish that
// consumers of the installed sibling can resolve it through the home.
const probe = `
cd -L -- "$1" || exit 10
entry="$PWD/devcanon-runtime/scripts/devcanon-runtime.sh"
resolved=$("$entry" resolve-entrypoint --from "$entry") || exit 11
[[ "$resolved" == "$entry" ]] || exit 12
"$resolved" contract || exit 13
`;

export function validRuntimeContract(stdout: string): boolean {
  try {
    const response = JSON.parse(stdout);
    return (
      response?.command_group === "devcanon-runtime" &&
      response.major_version === 1
    );
  } catch {
    return false;
  }
}

interface RuntimeCheck {
  name: string;
  status: "ok" | "warn" | "error";
  message: string;
}

export async function diagnoseInstalledRuntime(
  config: ResolvedConfig,
  manifest: Manifest,
): Promise<RuntimeCheck[]> {
  const results: RuntimeCheck[] = [];
  const targets = (["claude", "codex"] as const).filter(
    (t) => config.targets[t].enabled,
  );
  let normalized: ReturnType<typeof normalizeManifestIdentity>;
  try {
    normalized = normalizeManifestIdentity(manifest, config);
  } catch {
    return targets.map((target) => ({
      name: `${target}-runtime`,
      status: "warn",
      message:
        "Cannot verify manifest ownership. Check configured homes before sync.",
    }));
  }

  // Never inherit shell startup scripts, exported functions or runtime overrides.
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (
      /^(PATH|SystemRoot|WINDIR|SystemDrive|TEMP|TMP|TMPDIR|HOME|USERPROFILE|PATHEXT|ComSpec|LANG|LC_ALL|DEVCANON_GIT_BASH)$/iu.test(
        key,
      )
    )
      env[key] = value;
  }
  let bash: Awaited<ReturnType<typeof runResolveBashCommand>> | undefined;
  for (const target of targets) {
    const name = `${target}-runtime`;
    const home = config.targets[target].skillsHome;
    const installed = devcanonRuntimeDir(home);
    const records = normalized.manifest.records.filter(
      (record) =>
        record.target === target &&
        record.type === "skill" &&
        record.name === DEVCANON_RUNTIME_SKILL_NAME,
    );
    if (!records.length) {
      results.push({
        name,
        status: "warn",
        message:
          "No managed runtime recorded. Run devcanon sync to install it.",
      });
      continue;
    }
    let reason =
      "Managed runtime missing or changed. Check devcanon diff and rerun devcanon sync.";
    try {
      const [record] = records;
      if (
        records.length !== 1 ||
        record.installedPath !== installed ||
        (record.installMode === "symlink" &&
          record.generatedPath !==
            devcanonRuntimeDir(
              path.join(config.library.generatedDir, target, "skills"),
            ))
      )
        throw Error();
      await verifyManagedOutputIdentity({ config, record });
      if (
        (await hashDevcanonRuntimePayload(await realpath(installed))) !==
        record.contentHash
      )
        throw Error();
      const authority = await readFile(
        path.join(bundledDevcanonRuntimeDir(), RUNTIME_ENTRYPOINT),
      );
      const shell = await readFile(path.join(installed, RUNTIME_ENTRYPOINT));
      if (!authority.equals(shell)) throw Error();
      bash ??= await runResolveBashCommand([], env);
      if (bash.exitCode !== 0) {
        results.push({ name, status: "error", message: bash.stderr.trim() });
        continue;
      }
      reason =
        "Installed entrypoint resolution failed. Check Bash, executable permissions and skill links.";
      const { stdout } = await run(
        bash.stdout.trim(),
        [
          "--noprofile",
          "--norc",
          "-c",
          probe,
          "doctor",
          home.split(path.sep).join("/"),
        ],
        { env, timeout: 10000, maxBuffer: 8192, windowsHide: true },
      );
      reason = "Unexpected installed runtime contract. Rerun devcanon sync.";
      if (!validRuntimeContract(stdout)) throw Error();
      results.push({
        name,
        status: "ok",
        message:
          "Installed entrypoint resolved and runtime contract v1 verified",
      });
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === 13)
        reason = "Installed runtime contract failed. Rerun devcanon sync.";
      results.push({ name, status: "error", message: reason });
    }
  }
  return results;
}
