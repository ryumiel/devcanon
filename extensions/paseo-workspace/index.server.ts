import type { PluginServerContext } from "@getpaseo/plugin/server";
import { readProjectLedger } from "./server/read-ledger.ts";
import { projectLedger } from "./shared/ledger.ts";
import { issueMetadata, readMetadata } from "./shared/metadata.ts";
import { workspaceSettings } from "./shared/settings.ts";

import { cleanup } from "./server/cleanup.ts";
import { cleanupPreview, cleanupExecute } from "./shared/cleanup.ts";
export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(workspaceSettings);
  async function readProjects() {
    const saved = await settings.read();
    return saved.status === "ready" ? saved.values.projects : [];
  }
  server.handle(cleanupPreview, (input, ctx) =>
    cleanup(readProjects, ctx.paseo, input.repository, input.issue),
  );
  server.handle(cleanupExecute, (input, ctx) =>
    cleanup(
      readProjects,
      ctx.paseo,
      input.repository,
      input.issue,
      input.selections,
    ),
  );
  server.handle(issueMetadata, async ({ repository, number }) => {
    const saved = await settings.read();
    return saved.status === "ready"
      ? readMetadata(saved.values.projects, repository, number)
      : null;
  });
  server.handle(projectLedger, async ({ repository }) => {
    const saved = await settings.read();
    if (saved.status !== "ready")
      return {
        status: "unavailable" as const,
        observedAt: new Date().toISOString(),
        items: [],
      };
    return readProjectLedger(
      saved.values.projects.find(
        (project) => project.repository === repository,
      ),
    );
  });
  return () => {};
}
