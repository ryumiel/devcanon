import { matchesDestination } from "./destination.ts";
import type { Binding } from "./settings.ts";

interface Request {
  id: string;
  kind: string;
  name: string;
  title?: string;
  description?: string;
  input?: Record<string, unknown>;
  detail?: { type: string; command?: string; cwd?: string; filePath?: string };
}

interface Snapshot {
  address: Binding;
  agent: {
    id: string;
    archivedAt?: string | null;
    title: string | null;
    status: string;
    pendingPermissions: Request[];
  };
}

function excerpt(value: unknown, limit: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.length > limit ? trimmed.slice(0, limit - 1) + "…" : trimmed;
}

function permission(request: Request) {
  const detail = request.detail;
  // Providers may supply a structured detail, raw tool input, or only a title.
  const command =
    detail?.type === "shell" ? detail.command : request.input?.command;
  let path =
    request.input?.cwd ??
    request.input?.workdir ??
    request.input?.file_path ??
    request.input?.path;
  if (detail?.type === "shell") path = detail.cwd ?? path;
  if (detail && "filePath" in detail) path = detail.filePath;
  return {
    id: request.id,
    kind: request.kind,
    title:
      excerpt(request.title, 180) ??
      excerpt(request.name, 180) ??
      "Permission request",
    description: excerpt(request.description, 480),
    command: excerpt(command, 480),
    path: excerpt(path, 320),
  };
}
export type PermissionObservation = ReturnType<typeof permission>;

export interface SessionObservation {
  binding: Binding;
  title: string | null;
  status: string;
  observedAt: string;
  permissions: PermissionObservation[];
  totalPermissions: number;
}

export async function readSessionObservation(
  binding: Binding,
  hostId: string,
  online: boolean,
  read: (binding: Binding) => Promise<Snapshot | null>,
): Promise<SessionObservation | null> {
  if (!online || binding.serverId !== hostId) return null;
  try {
    const snapshot = await read(binding);
    if (!snapshot || !matchesDestination(binding, snapshot)) return null;
    const { title, status, pendingPermissions } = snapshot.agent;
    if (!Array.isArray(pendingPermissions)) return null;
    return {
      binding,
      title: excerpt(title, 180),
      status,
      observedAt: new Date().toISOString(),
      permissions: pendingPermissions.slice(0, 16).map(permission),
      totalPermissions: pendingPermissions.length,
    };
  } catch {
    return null;
  }
}

export type SessionState = {
  state: "loading" | "current" | "unavailable";
  last: SessionObservation | null;
  resolved: boolean;
};

export function sessionState(
  previous: SessionState | undefined,
  observation: SessionObservation | null,
): SessionState {
  if (!observation) {
    return {
      state: "unavailable",
      last: previous?.last ?? null,
      resolved: false,
    };
  }
  return {
    state: "current",
    last: observation,
    resolved:
      observation.totalPermissions === 0 &&
      (!!previous?.last?.totalPermissions || !!previous?.resolved),
  };
}

export function sessionReadScope(
  bindings: ReadonlyArray<Binding | undefined>,
  inactive: readonly Binding[],
  hostId: string,
) {
  const unavailable = new Set(
    inactive.filter((b) => b.serverId === hostId).map((b) => b.agentId),
  );
  const agents = Array.from(
    new Set(
      bindings.flatMap((b) => (b?.serverId === hostId ? [b.agentId] : [])),
    ),
  ).sort();
  return { agents, readable: agents.filter((id) => !unavailable.has(id)) };
}
