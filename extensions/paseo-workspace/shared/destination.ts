import type { Binding } from "./settings.ts";

type AddressedAgent = {
  address: Binding;
  agent: { id: string; archivedAt?: string | null };
};

type AgentReader = (binding: Binding) => Promise<AddressedAgent | null>;

export function matchesDestination(binding: Binding, observed: AddressedAgent) {
  return (
    observed.address.serverId === binding.serverId &&
    observed.address.agentId === binding.agentId &&
    observed.agent.id === binding.agentId &&
    observed.agent.archivedAt == null
  );
}

export async function verifyDestination(
  binding: Binding,
  selectedHostId: string,
  online: boolean,
  read: AgentReader,
  stillEligible?: () => Promise<boolean>,
): Promise<"verified" | "wrong-host" | "offline" | "unverified"> {
  if (binding.serverId !== selectedHostId) return "wrong-host";
  if (!online) return "offline";

  try {
    const observed = await read(binding);
    if (!observed || !matchesDestination(binding, observed))
      return "unverified";
    // The requesting ledger record may change while the SDK resolves the session.
    return !stillEligible || (await stillEligible())
      ? "verified"
      : "unverified";
  } catch {
    return "unverified";
  }
}
