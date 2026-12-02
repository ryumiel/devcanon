import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createPaseoClient } from "@getpaseo/client";

const plugin = fileURLToPath(new URL("..", import.meta.url));
const cli = process.env.PASEO_CLI || "paseo";
assert.equal(
  execFileSync(cli, ["--version"], { encoding: "utf8" }).trim(),
  "0.18.2",
);
const scratch = resolve(plugin, "../../.ephemeral");
await mkdir(scratch, { recursive: true });
const root = await realpath(await mkdtemp(join(scratch, "overview-")));
const home = join(root, "daemon");
await mkdir(home, { mode: 0o700 });
const socket = createServer();
await new Promise((done) => socket.listen(0, "127.0.0.1", done));
const { port } = socket.address();
await new Promise((done) => socket.close(done));
const listen = `127.0.0.1:${port}`;
await writeFile(
  join(home, "config.json"),
  JSON.stringify({
    version: 1,
    daemon: { listen, relay: { enabled: false } },
    pluginsEnabled: true,
    features: { webUi: { enabled: true } },
  }),
);
const run = (...args) =>
  execFileSync(cli, ["--home", home, ...args], {
    encoding: "utf8",
    cwd: root,
  });
run("daemon", "start");
try {
  const { serverId } = JSON.parse(run("daemon", "status", "--json"));
  run("plugin", "install", plugin);
  const client = createPaseoClient({ url: `ws://${listen}/ws` });
  const agents = {};
  await client.connect();
  try {
    for (const role of [
      "main",
      "coordinator",
      "owner",
      "cli",
      "docs",
      "focused",
      "discussion",
    ]) {
      const cwd = join(root, role);
      await mkdir(cwd);
      const title = `Demo ${role}`;
      const workspace = JSON.parse(
        run(
          "workspace",
          "create",
          "--isolation",
          "local",
          "--path",
          cwd,
          "--title",
          title,
          "--json",
        ),
      );
      const options =
        role === "focused"
          ? { sandbox_mode: "read-only", approval_policy: "on-request" }
          : {};
      const agent = await client.agents.create({
        config: {
          provider: process.env.DEMO_PROVIDER || "codex/gpt-6.2-sol",
          options,
        },
        cwd,
        workspaceId: workspace.workspaceId,
        title,
      });
      agents[role] = { agentId: agent.id, workspaceId: workspace.workspaceId };
    }
  } finally {
    await client.close();
  }
  await writeFile(
    join(root, "demo.json"),
    JSON.stringify({ listen, serverId, agents }, null, 2),
  );
  console.log(root);
} catch (error) {
  run("daemon", "stop");
  throw error;
}
