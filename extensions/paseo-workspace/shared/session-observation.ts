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

export interface QuestionObservation {
  binding: Binding;
  requestId: string;
  index: number;
  id: string | null;
  header: string | null;
  question: string | null;
  options: { label: string; description: string | null }[];
  totalOptions: number;
  isOther: boolean | null;
  multiSelect: boolean | null;
  allowEmpty: boolean | null;
  placeholder: string | null;
  dismissLabel: string | null;
  verifiable: boolean;
  contextKey: string | null;
}

const maxItems = 16;
const maxOptions = 12;

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

// Compare the original values, including text and options beyond the display
// excerpt. Keep verification bounded independently for each prompt.
function questionKey(
  request: Request,
  q: Record<string, unknown>,
): string | null {
  const flags = [
    q.isOther,
    q.allowOther,
    q.multiSelect,
    q.allowEmpty,
    q.isSecret,
  ];
  if (
    typeof request.id !== "string" ||
    !request.id ||
    typeof q.question !== "string" ||
    !q.question.trim() ||
    flags.some((value) => value !== undefined && typeof value !== "boolean") ||
    (q.isOther !== undefined &&
      q.allowOther !== undefined &&
      q.isOther !== q.allowOther)
  )
    return null;
  const options = q.options === undefined ? [] : q.options;
  if (!Array.isArray(options) || options.length > 128) return null;
  const fields = [
    request.id,
    request.name,
    request.title,
    request.description,
    q.id,
    q.header,
    q.question,
    q.placeholder,
    q.dismissLabel,
  ];
  for (const option of options) {
    const { label, description } = object(option);
    if (typeof label !== "string" || !label.trim()) return null;
    fields.push(label, description);
  }
  let length = 0;
  for (const field of fields) {
    if (field === undefined) continue;
    if (typeof field !== "string") return null;
    length += field.length;
    if (length > 65536) return null;
  }
  return JSON.stringify([fields, flags]);
}

function projectQuestion(
  binding: Binding,
  request: Request,
  value: unknown,
  index: number,
): QuestionObservation {
  const q = object(value);
  const options = Array.isArray(q.options) ? q.options : [];
  const contextKey = questionKey(request, q);
  const other = q.allowOther ?? q.isOther;
  return {
    binding,
    requestId: request.id,
    index,
    id: typeof q.id === "string" && q.id.length <= 65536 ? q.id : null,
    header: excerpt(q.header, 180),
    question: excerpt(q.question, 960),
    options: options.slice(0, maxOptions).flatMap((option) => {
      const content = object(option);
      const label = excerpt(content.label, 240);
      return label
        ? [{ label, description: excerpt(content.description, 480) }]
        : [];
    }),
    totalOptions: options.length,
    isOther:
      typeof other === "boolean" &&
      (q.isOther === undefined || q.isOther === other)
        ? other
        : null,
    multiSelect: typeof q.multiSelect === "boolean" ? q.multiSelect : null,
    allowEmpty: typeof q.allowEmpty === "boolean" ? q.allowEmpty : null,
    placeholder: excerpt(q.placeholder, 480),
    dismissLabel: excerpt(q.dismissLabel, 180),
    verifiable: contextKey !== null,
    contextKey,
  };
}

export interface SessionObservation {
  binding: Binding;
  title: string | null;
  status: string;
  observedAt: string;
  permissions: PermissionObservation[];
  totalPermissions: number;
  questions: QuestionObservation[];
  totalQuestions: number;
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
    const permissions: PermissionObservation[] = [];
    const questions: QuestionObservation[] = [];
    let totalPermissions = 0;
    let totalQuestions = 0;
    for (const request of pendingPermissions) {
      if (request.kind === "question") {
        const prompts = request.input?.questions;
        const entries =
          Array.isArray(prompts) && prompts.length ? prompts : [null];
        totalQuestions += entries.length;
        for (const [index, prompt] of entries
          .slice(0, maxItems - questions.length)
          .entries()) {
          questions.push(projectQuestion(binding, request, prompt, index));
        }
      } else {
        totalPermissions++;
        if (permissions.length < maxItems)
          permissions.push(permission(request));
      }
    }
    return {
      binding,
      title: excerpt(title, 180),
      status,
      observedAt: new Date().toISOString(),
      permissions,
      totalPermissions,
      questions,
      totalQuestions,
    };
  } catch {
    return null;
  }
}

export function matchesPendingQuestions(
  observation: SessionObservation | null,
  expected: readonly QuestionObservation[],
  unique: readonly QuestionObservation[] = [],
) {
  if (!observation || !expected.length) return false;
  const { questions, binding } = observation;
  if (unique.length && observation.totalQuestions !== questions.length)
    return false;
  const stillPending = (q: QuestionObservation) =>
    q.binding.serverId === binding.serverId &&
    q.binding.agentId === binding.agentId &&
    q.verifiable &&
    q.contextKey !== null &&
    questions.some(
      (next) =>
        next.requestId === q.requestId &&
        next.index === q.index &&
        next.contextKey === q.contextKey,
    );
  return (
    expected.every(stillPending) &&
    unique.every(
      (q) =>
        q.id !== null &&
        stillPending(q) &&
        questions.filter(
          (next) => next.requestId === q.requestId && next.id === q.id,
        ).length === 1,
    )
  );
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
      observation.totalPermissions === 0 && !!previous?.last?.totalPermissions,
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
