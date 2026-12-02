import type { LedgerItem } from "../shared/ledger.ts";
import type { Binding, Project } from "../shared/settings.ts";
import type {
  QuestionObservation,
  SessionState,
} from "../shared/session-observation.ts";
import { sameBinding } from "./project-roles.ts";

type Decision = NonNullable<LedgerItem["decision"]>;
type DecisionRecord = {
  number: number;
  detail?: string;
  decision: Decision;
  match?: QuestionObservation;
  actionable: boolean;
};

function current(item: LedgerItem, now: number) {
  return (
    item.wait === "user_confirmation" &&
    item.state !== "CLOSED" &&
    item.decision &&
    Date.parse(item.decision.expiresAt) > now
  );
}

function pointsTo(decision: Decision, question: QuestionObservation) {
  return (
    decision.nativeQuestion?.requestId === question.requestId &&
    decision.nativeQuestion?.questionId === question.id
  );
}

/** Historical references veto a conflicting inferred issue, never create a route. */
export function scopeAgrees(
  items: LedgerItem[],
  number: number,
  q: QuestionObservation,
) {
  return !items.some((item) => {
    if (item.number === number) return false;
    const historical = item.historicalNativeQuestion;
    return (
      (sameBinding(item.decision?.session, q.binding) &&
        !!item.decision &&
        pointsTo(item.decision, q)) ||
      (sameBinding(historical?.session, q.binding) &&
        historical?.requestId === q.requestId &&
        historical.questionId === q.id)
    );
  });
}

function boundInProject(project: Project, binding: Binding) {
  return [
    project.mainDiscussion,
    project.coordinator,
    ...project.issues.flatMap((i) => [
      i.owner,
      i.context?.verifier,
      i.context?.focused?.session,
    ]),
  ].some((b) => sameBinding(b, binding));
}
function dedicatedIssue(
  project: Project,
  binding: Binding,
  projects: readonly Project[],
) {
  if (
    projects.some(
      (p) => p.repository !== project.repository && boundInProject(p, binding),
    ) ||
    sameBinding(project.mainDiscussion, binding) ||
    sameBinding(project.coordinator, binding)
  )
    return;
  const assignments = project.issues.filter((issue) =>
    [
      issue.owner,
      issue.context?.verifier,
      issue.context?.focused?.session,
    ].some((b) => sameBinding(b, binding)),
  );
  return assignments.length === 1 ? assignments[0].number : undefined;
}

/** Group navigation by origin; correlate records only through a unique explicit reference. */
export function questionGroup(
  project: Project,
  binding: Binding,
  items: LedgerItem[],
  session: SessionState,
  issueNumber?: number,
  projects: readonly Project[] = [],
  now = Date.now(),
  ledgerReady = true,
) {
  const atOrigin = items.filter(
    (item) =>
      ledgerReady &&
      current(item, now) &&
      sameBinding(item.decision?.session, binding),
  );
  const native = sameBinding(binding, session.last?.binding)
    ? (session.last?.questions ?? []).filter((q) =>
        sameBinding(q.binding, binding),
      )
    : [];
  const all: DecisionRecord[] = atOrigin.map((item) => {
    const decision = item.decision!;
    const candidates = native.filter((q) => pointsTo(decision, q));
    const candidate = candidates[0];
    const match =
      session.last?.totalQuestions === native.length &&
      candidates.length === 1 &&
      candidate.verifiable &&
      atOrigin.filter((row) => pointsTo(row.decision!, candidate)).length === 1
        ? candidate
        : undefined;
    return {
      number: item.number,
      detail: item.detail,
      decision,
      match,
      actionable:
        session.state === "current" && (!decision.nativeQuestion || !!match),
    };
  });
  const records = all.filter(
    (row) => issueNumber === undefined || row.number === issueNumber,
  );
  const dedicated =
    native.length && issueNumber !== undefined
      ? dedicatedIssue(project, binding, projects)
      : undefined;
  const questions = native.filter((q) => {
    if (issueNumber === undefined) return true;
    const claims = all.filter((row) => pointsTo(row.decision, q));
    if (claims.length)
      return (
        claims.length === 1 &&
        claims[0].number === issueNumber &&
        claims[0].match === q
      );
    return dedicated === issueNumber && scopeAgrees(items, issueNumber, q);
  });
  const unconfirmedIssueScope =
    issueNumber !== undefined && !!project.ledgerPath && !ledgerReady;
  const actionableQuestions =
    session.state === "current" && !unconfirmedIssueScope
      ? questions.filter((q) => q.verifiable)
      : [];
  return {
    issueNumber,
    unconfirmedIssueScope,
    needsLedgerOrigin: !boundInProject(project, binding),
    records,
    questions,
    actionableQuestions,
    canOpen:
      records.some((r) => r.actionable) || actionableQuestions.length > 0,
  };
}

export function hasCurrentLedgerOrigin(
  items: LedgerItem[],
  binding: Binding,
  now = Date.now(),
) {
  return items.some(
    (row) => current(row, now) && sameBinding(row.decision?.session, binding),
  );
}

export function sameCurrentDecisions(
  expected: ReadonlyArray<
    Pick<DecisionRecord, "number" | "decision" | "detail">
  >,
  fresh: LedgerItem[],
  now = Date.now(),
) {
  return expected.every(({ number, decision: a, detail }) => {
    const item = fresh.find((row) => row.number === number);
    if (!item || !current(item, now)) return false;
    const b = item.decision!;
    if (
      b.nativeQuestion &&
      fresh.some(
        (other) =>
          other.number !== number &&
          current(other, now) &&
          sameBinding(other.decision?.session, b.session) &&
          other.decision?.nativeQuestion?.requestId ===
            b.nativeQuestion!.requestId &&
          other.decision?.nativeQuestion?.questionId ===
            b.nativeQuestion!.questionId,
      )
    )
      return false;
    return (
      detail === item.detail &&
      a.id === b.id &&
      a.question === b.question &&
      a.requestedBy === b.requestedBy &&
      a.observedAt === b.observedAt &&
      a.expiresAt === b.expiresAt &&
      sameBinding(a.session, b.session) &&
      a.nativeQuestion?.requestId === b.nativeQuestion?.requestId &&
      a.nativeQuestion?.questionId === b.nativeQuestion?.questionId
    );
  });
}
