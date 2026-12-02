import type { Binding } from "./settings.ts";

type AgentReader = (binding: Binding) => Promise<{
  address: Binding;
  agent: { id: string; archivedAt?: string | null };
} | null>;

export async function verifyDestination(
  binding: Binding,
  selectedHostId: string,
  online: boolean,
  read: AgentReader,
): Promise<"verified" | "wrong-host" | "offline" | "unverified"> {
  if (binding.serverId !== selectedHostId) return "wrong-host";
  if (!online) return "offline";

  try {
    const observed = await read(binding);
    if (
      observed?.address.serverId === binding.serverId &&
      observed.address.agentId === binding.agentId &&
      observed.agent.id === binding.agentId &&
      observed.agent.archivedAt == null
    ) {
      return "verified";
    }
  } catch {
    // Connection and agent lookup failures leave the destination unverified.
  }
  return "unverified";
}
