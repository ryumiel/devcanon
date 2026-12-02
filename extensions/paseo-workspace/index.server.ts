import type { PluginServerContext } from "@getpaseo/plugin/server";
import { issueMetadata, readMetadata } from "./shared/metadata.ts";
import { workspaceSettings } from "./shared/settings.ts";

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(workspaceSettings);
  server.handle(issueMetadata, async ({ repository, number }) => {
    const saved = await settings.read();
    return saved.status === "ready"
      ? readMetadata(saved.values.projects, repository, number)
      : null;
  });
  return () => {};
}
