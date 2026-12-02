import { useLayoutEffect, useState } from "react";
import type { Binding } from "../shared/settings.ts";
import {
  sessionReadScope,
  sessionState,
  type SessionState,
} from "../shared/session-observation.ts";
import { observeSession } from "./read-agent.ts";

const unavailable: SessionState = {
  state: "unavailable",
  last: null,
  resolved: false,
};

export function useProjectSessions(
  bindings: ReadonlyArray<Binding | undefined>,
  hostId: string,
  online: boolean,
  refresh: number,
  inactive: readonly Binding[] = [],
) {
  const scope = sessionReadScope(bindings, inactive, hostId);
  const identity = JSON.stringify(scope);
  const [states, setStates] = useState<Map<string, SessionState>>(
    () => new Map(),
  );

  useLayoutEffect(() => {
    let active = true;
    const { agents, readable }: ReturnType<typeof sessionReadScope> =
      JSON.parse(identity);
    const authorized = new Set(readable);
    setStates(
      (previous) =>
        new Map(
          agents.map((id) => {
            const last = previous.get(id);
            return [
              id,
              {
                state: online && authorized.has(id) ? "loading" : "unavailable",
                last:
                  last?.last?.binding.serverId === hostId ? last.last : null,
                resolved:
                  last?.last?.binding.serverId === hostId && last.resolved,
              },
            ];
          }),
        ),
    );
    const remaining = readable.values();
    async function observeNext() {
      for (const agentId of remaining) {
        if (!active) return;
        const result = await observeSession(
          { serverId: hostId, agentId },
          hostId,
          online,
        );
        if (!active) return;
        setStates((previous) =>
          new Map(previous).set(
            agentId,
            sessionState(previous.get(agentId), result),
          ),
        );
      }
    }
    if (online) {
      for (let i = 0; i < Math.min(4, readable.length); i++) void observeNext();
    }
    return () => {
      active = false;
    };
  }, [hostId, identity, online, refresh]);

  return (binding?: Binding): SessionState => {
    if (!binding || binding.serverId !== hostId) return unavailable;
    const observed = states.get(binding.agentId);
    if (!scope.agents.includes(binding.agentId)) return unavailable;
    if (!online || !scope.readable.includes(binding.agentId)) {
      return {
        state: "unavailable",
        last: observed?.last ?? null,
        resolved: false,
      };
    }
    if (!observed) return { ...unavailable, state: "loading" };
    return observed;
  };
}
