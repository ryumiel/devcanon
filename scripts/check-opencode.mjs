// Opt-in live client check. Run after pnpm run build:runtime.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parse, stringify } from "yaml";

const root = fileURLToPath(new URL("../", import.meta.url));
const cli = path.join(root, "dist/cli/source.js");
const source = parse(
  readFileSync(path.join(root, "devcanon.config.yaml"), "utf8"),
);
const names = readdirSync(path.join(root, "skills")).filter((name) =>
  existsSync(path.join(root, "skills", name, "SKILL.md")),
);
const roles = readdirSync(path.join(root, "agents"))
  .filter((name) => name.endsWith(".yaml"))
  .map((name) => path.basename(name, ".yaml"));

// The first skill query may precede discovery. Keep one private server alive
// until it has indexed the fixture. Never print the startup credentials.
async function discover(home, env, expected = names) {
  const server = spawn(
    "opencode",
    ["serve", "--hostname", "127.0.0.1", "--port", "0"],
    {
      cwd: home,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const closed = once(server, "close");
  let startup = "";
  for (const stream of [server.stdout, server.stderr])
    stream.on("data", (chunk) => {
      if (startup.length < 4096) startup += chunk.toString();
    });
  try {
    const deadline = Date.now() + 20000;
    let count = 0;
    while (server.exitCode === null && Date.now() < deadline) {
      await delay(200);
      const url = startup.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
      const password = startup.match(/server password (\S+)\s/)?.[1];
      if (!url || !password) continue;
      const response = await fetch(`${url}/api/skill`, {
        headers: {
          authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`,
        },
        redirect: "error",
        signal: AbortSignal.timeout(5000),
      });
      assert.equal(response.status, 200, "private skill discovery");
      const { data } = await response.json();
      count = data.length;
      if (
        expected.every((name) =>
          data.some(
            (skill) =>
              skill.id === name &&
              path.normalize(skill.path) ===
                path.join(
                  env.XDG_CONFIG_HOME,
                  "opencode",
                  "skills",
                  name,
                  "SKILL.md",
                ),
          ),
        )
      )
        return data;
    }
    throw new Error(`OpenCode discovered ${count} skills before timeout`);
  } finally {
    if (server.exitCode === null) {
      if (process.platform === "win32")
        execFileSync("taskkill", ["/T", "/F", "/PID", String(server.pid)], {
          stdio: "ignore",
        });
      else server.kill();
    }
    await closed;
  }
}

async function inspect(home, mode, mixed) {
  const env = { HOME: home, USERPROFILE: home };
  for (const [key, value] of Object.entries(process.env)) {
    if (
      /^(path|pathext|comspec|systemroot|windir|temp|tmp|lang|shell)$/i.test(
        key,
      )
    )
      env[key] = value;
  }
  for (const key of ["CONFIG", "DATA", "CACHE", "STATE"])
    env[`XDG_${key}_HOME`] = path.join(home, key.toLowerCase());
  env.APPDATA = path.join(home, "roaming");
  env.LOCALAPPDATA = path.join(home, "local");
  const run = (file, args) =>
    execFileSync(file, args, {
      env,
      cwd: home,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
      timeout: 90000,
    });
  assert.equal(
    run(process.execPath, ["-p", "require('os').homedir()"]).trim(),
    home,
  );
  const dc = (...args) => run(process.execPath, [cli, ...args]);
  const client = (...args) =>
    JSON.parse(run("opencode", [...args, "--standalone"]));
  const config = structuredClone(source);
  for (const key of ["skills", "agents"]) {
    cpSync(path.join(root, key), path.join(home, key), {
      recursive: true,
      dereference: true,
    });
  }
  config.library = {
    skillsDir: "./skills",
    agentsDir: "./agents",
    generatedDir: "./generated",
  };
  config.manifest.path = path.join(home, "manifest.json");
  if (!mixed) config.targets = {};
  config.targets.opencode = { enabled: true, installMode: mode };
  for (const [name, profile] of Object.entries(config.modelProfiles))
    profile.opencode = `fixture/${name}#test`;
  config.toolNames["github-cli"].opencode = "gh";
  config.fileArtifacts["workflow-guide"].opencode = "WORKFLOW.md";
  writeFileSync(path.join(home, "devcanon.config.yaml"), stringify(config));
  const native = path.join(env.XDG_CONFIG_HOME, "opencode");
  const skillHome = path.join(native, "skills");
  const peer = path.join(home, ".agents/skills/branch-review/SKILL.md");
  const sentinel = path.join(native, "skills", "unmanaged.txt");
  mkdirSync(skillHome, { recursive: true });
  writeFileSync(sentinel, "preserve");
  console.log(
    run("opencode", ["--version"]).trim(),
    mode,
    mixed ? "mixed" : "solo",
  );
  dc("render", "--target", "opencode");
  dc("validate");
  dc("sync", "--dry-run");
  assert(!existsSync(config.manifest.path));
  dc("sync", "--mode", mode);
  const reviewSource = path.join(home, "skills/branch-review/SKILL.md");
  const marker = "OpenCode fixture revision two";
  writeFileSync(
    reviewSource,
    `${readFileSync(reviewSource, "utf8")}\n${marker}\n`,
  );
  dc("sync", "--target", "opencode");
  assert(
    readFileSync(
      path.join(skillHome, "branch-review/SKILL.md"),
      "utf8",
    ).includes(marker),
  );
  if (mixed) assert(!readFileSync(peer, "utf8").includes(marker));
  dc("diff", "--target", "opencode", "--check");
  const diagnostics = JSON.parse(dc("--json", "doctor"));
  assert(
    diagnostics.some(
      (entry) => entry.name === "opencode-runtime" && entry.status === "ok",
    ),
  );
  const manifest = () => JSON.parse(readFileSync(config.manifest.path, "utf8"));
  assert.equal(
    manifest().records.filter((r) => r.target === "opencode").length,
    names.length + roles.length + 1,
  );
  assert.equal(existsSync(peer), mixed);
  const selected = await discover(home, env);
  for (const name of names) {
    const matches = selected.filter((item) => item.id === name);
    assert.equal(matches.length, 1, `Expected one skill: ${name}`);
    const file = path.join(skillHome, name, "SKILL.md");
    assert.equal(path.normalize(matches[0].path), file);
    assert(matches[0].content.trim().length > 0);
    if (name === "branch-review") assert(matches[0].content.includes(marker));
    assert(readFileSync(file, "utf8").includes(matches[0].content.trim()));
  }
  const definitions = client("debug", "agents");
  for (const id of roles) {
    const role = definitions.find((item) => item.id === id);
    assert.equal(role?.mode, "subagent", id);
    const profile = parse(
      readFileSync(path.join(home, "agents", `${id}.yaml`), "utf8"),
    ).opencode.modelProfile;
    assert.deepEqual(role.model, {
      providerID: "fixture",
      id: profile,
      variant: "test",
    });
    assert(role.system.trim());
  }
  assert(
    existsSync(
      path.join(
        skillHome,
        "branch-review/references/prepare-review-inputs-usage.md",
      ),
    ),
  );
  console.log(
    "Loaded",
    names.length,
    "skills and",
    roles.length,
    "roles; linked:",
    lstatSync(path.join(skillHome, "branch-review")).isSymbolicLink(),
  );
  if (mixed) {
    assert.notEqual(
      readFileSync(
        path.join(home, ".agents/skills/play-review/SKILL.md"),
        "utf8",
      ),
      readFileSync(path.join(skillHome, "play-review/SKILL.md"), "utf8"),
    );
    dc("uninstall", "--target", "codex");
    assert(!existsSync(peer));
    assert(existsSync(path.join(skillHome, "branch-review/SKILL.md")));
    await discover(home, env);
    dc("sync", "--target", "codex", "--mode", mode);
  }
  const peers = () => manifest().records.filter((r) => r.target !== "opencode");
  const retained = peers();
  dc("uninstall", "--target", "opencode");
  assert.deepEqual(peers(), retained);
  assert(!existsSync(path.join(skillHome, "branch-review")));
  assert.equal(existsSync(peer), mixed);
  assert.equal(readFileSync(sentinel, "utf8"), "preserve");
  const probe = path.join(skillHome, "discovery-probe");
  mkdirSync(probe);
  writeFileSync(
    path.join(probe, "SKILL.md"),
    "---\nname: discovery-probe\ndescription: Verify indexing after uninstall\n---\nprobe\n",
  );
  const remaining = await discover(home, env, ["discovery-probe"]);
  assert(
    !remaining.some(
      (skill) =>
        names.includes(skill.id) &&
        path.normalize(skill.path).startsWith(skillHome + path.sep),
    ),
  );
  assert(!client("debug", "agents").some((role) => roles.includes(role.id)));
  console.log(
    "After removal, compatibility skills visible:",
    remaining.filter((skill) => names.includes(skill.id)).length,
  );
  console.log("Removal verified; preserved", retained.length, "peer records.");
}

const base =
  process.platform === "win32" ? path.join(tmpdir(), "opencode") : tmpdir();
mkdirSync(base, { recursive: true });
for (const mode of ["copy", "symlink"]) {
  for (const mixed of [false, true]) {
    const home = mkdtempSync(path.join(base, "devcanon client "));
    try {
      await inspect(home, mode, mixed);
    } finally {
      rmSync(home, { recursive: true, force: true, maxRetries: 5 });
    }
  }
}
