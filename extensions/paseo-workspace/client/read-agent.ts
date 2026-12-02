import { getPaseoClient } from "@getpaseo/plugin/client";
import type { Binding } from "../shared/settings.ts";

export async function readAgent({ serverId, agentId }: Binding) {
  const handle = getPaseoClient(serverId).agents.ref(agentId);
  const result = await handle.refresh();
  return result && { agent: result.agent, address: handle.address };
}
