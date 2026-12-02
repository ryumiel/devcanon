import { getPaseoClient } from "@getpaseo/plugin/client";
import {
  readSessionObservation,
  matchesPendingQuestions,
  type QuestionObservation,
} from "../shared/session-observation.ts";
export type {
  PermissionObservation,
  QuestionObservation,
  SessionObservation,
} from "../shared/session-observation.ts";
import type { Binding } from "../shared/settings.ts";

export async function readAgent({ serverId, agentId }: Binding) {
  const handle = getPaseoClient(serverId).agents.ref(agentId);
  const result = await handle.refresh();
  return result && { agent: result.agent, address: handle.address };
}

export function observeSession(
  binding: Binding,
  selectedHostId: string,
  online: boolean,
) {
  return readSessionObservation(binding, selectedHostId, online, readAgent);
}

export async function verifyPendingPermission(
  binding: Binding,
  selectedHostId: string,
  online: boolean,
  id: string,
) {
  const observed = await observeSession(binding, selectedHostId, online);
  return observed?.permissions.some((request) => request.id === id) ?? false;
}

export async function verifyPendingQuestions(
  binding: Binding,
  selectedHostId: string,
  online: boolean,
  questions: readonly QuestionObservation[],
  unique: readonly QuestionObservation[] = [],
) {
  return matchesPendingQuestions(
    await observeSession(binding, selectedHostId, online),
    questions,
    unique,
  );
}
