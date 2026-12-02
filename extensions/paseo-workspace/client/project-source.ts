import { useRpc } from "@getpaseo/plugin/client";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  useMemo,
} from "react";
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { projectLedger } from "../shared/ledger.ts";
import { issueMetadata } from "../shared/metadata.ts";
import type { Project } from "../shared/settings.ts";
import { useSource } from "./use-source.ts";
import { useProjectSessions } from "./use-project-sessions.ts";

export type Issue = Project["issues"][number];
export { sameBinding } from "./project-roles.ts";
import { projectRoles } from "./project-roles.ts";

export function useProjectSource(
  project: Project,
  host: PluginScreenProps["host"],
  online: boolean,
  revision: string,
  refresh: number,
  projects: Project[],
) {
  const ledgerRead = useRpc(projectLedger);
  const ledgerRequest = useCallback(async () => {
    const result = await ledgerRead({ repository: project.repository });
    return result.status === "ready" ? result : null;
  }, [ledgerRead, project.repository]);
  const sourceKey = JSON.stringify([host.id, project.repository, revision]);
  const ledger = useSource(
    sourceKey + "/ledger",
    online && !!project.ledgerPath,
    refresh,
    ledgerRequest,
  );
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const times = (ledger.last?.items ?? [])
      .flatMap((i) => (i.decision ? [Date.parse(i.decision.expiresAt)] : []))
      .filter((t) => t > now);
    if (!times.length) return;
    const timeout = setTimeout(
      () => setNow(Date.now()),
      Math.max(1, Math.min(2147483647, Math.min(...times) - Date.now() + 1)),
    );
    return () => clearTimeout(timeout);
  }, [now, ledger.last]);
  const sessions = useMemo(
    () =>
      projectRoles(
        project,
        ledger.last?.items ?? [],
        ledger.status !== "ready",
        now,
      ),
    [project, ledger.last, ledger.status, now],
  );
  const lookup = useProjectSessions(
    sessions.map((s) => s.binding),
    host.id,
    online,
    refresh,
    sessions.filter((s) => s.inactive).map((s) => s.binding),
  );
  return {
    project,
    projects,
    host,
    online,
    refresh,
    sourceKey,
    ledger,
    sessions,
    lookup,
  };
}
export type ProjectData = ReturnType<typeof useProjectSource>;
export const Data = createContext<ProjectData | null>(null);
export function useData() {
  const data = useContext(Data);
  if (!data) throw Error("Project data is missing.");
  return data;
}

export function useMetadata(number: number) {
  const { project, online, sourceKey, refresh } = useData();
  const lookup = useRpc(issueMetadata);
  const read = useCallback(
    () => lookup({ repository: project.repository, number }),
    [lookup, project.repository, number],
  );
  return useSource(sourceKey + "/github/" + number, online, refresh, read);
}
