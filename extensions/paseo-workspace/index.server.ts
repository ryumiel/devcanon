import type { PluginServerContext } from "@getpaseo/plugin/server";
import { workspaceSettings } from "./shared/settings.ts";

export default function contribute(server: PluginServerContext) {
  server.registerSettings(workspaceSettings);
  return () => {};
}
