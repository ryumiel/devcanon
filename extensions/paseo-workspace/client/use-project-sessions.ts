import { useLayoutEffect, useState } from "react";
import type { Binding } from "../shared/settings.ts";
import {
  sessionReadScope,
  type SessionState,
} from "../shared/session-observation.ts";
import { ProjectSessionReads } from "./session-reads.ts";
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

  const [reads] = useState(
    () => new ProjectSessionReads(observeSession, setStates),
  );
  useLayoutEffect(() => () => reads.clear(), [reads]);
  useLayoutEffect(() => {
    const { agents, readable }: ReturnType<typeof sessionReadScope> =
      JSON.parse(identity);
    reads.update(hostId, refresh, agents, online ? readable : []);
  }, [reads, hostId, identity, online, refresh]);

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
