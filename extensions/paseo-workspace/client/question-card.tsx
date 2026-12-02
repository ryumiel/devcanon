import { useRpc } from "@getpaseo/plugin/client";
import { View } from "react-native";
import { projectLedger } from "../shared/ledger.ts";
import type { Binding } from "../shared/settings.ts";
import type {
  QuestionObservation,
  SessionState,
} from "../shared/session-observation.ts";
import { Copy, dateLabel, Panel, Title } from "./overview-ui.tsx";
import { Conversation } from "./project-actions.tsx";
import { sameBinding, useData } from "./project-source.ts";
import {
  hasCurrentLedgerOrigin,
  questionGroup,
  scopeAgrees,
  sameCurrentDecisions,
} from "./question-group.ts";

function NativePrompt({
  question,
  repeatPrompt,
  issue,
  stale,
}: {
  question: QuestionObservation;
  repeatPrompt: boolean;
  issue?: number;
  stale: boolean;
}) {
  return (
    <View style={{ gap: 4 }}>
      <Copy small strong>
        {stale ? "Last observed Paseo question" : "Paseo question"}
        {issue ? ` · #${issue}` : ""}
        {question.header ? " · " + question.header : ""}
      </Copy>
      {repeatPrompt && (
        <Title>{question.question ?? "Question text unavailable"}</Title>
      )}
      {question.options.length > 0 && (
        <Copy>
          Choices · {question.options.map((option) => option.label).join(" / ")}
        </Copy>
      )}
      {question.options.map(
        (option, i) =>
          option.description && (
            <Copy small key={i}>
              {option.label} · {option.description}
            </Copy>
          ),
      )}
      {question.options.length > 0 && question.multiSelect !== null && (
        <Copy small>
          {question.multiSelect
            ? "Multiple choices allowed."
            : "Choose one option."}
        </Copy>
      )}
      {question.allowEmpty && <Copy small>An empty response is allowed.</Copy>}
      {question.placeholder && (
        <Copy small>Input hint · {question.placeholder}</Copy>
      )}
      {question.dismissLabel && (
        <Copy small>Dismiss option · {question.dismissLabel}</Copy>
      )}
      {question.totalOptions > question.options.length && (
        <Copy small>
          Additional choices are available in the originating session.
        </Copy>
      )}
      {!question.verifiable && (
        <Copy small>The question details could not be verified.</Copy>
      )}
      {question.isOther && (
        <Copy small>A free-text response is available.</Copy>
      )}
      <Copy small>
        Request {question.requestId}
        {question.id !== null ? ` · Question ${question.id}` : ""}
      </Copy>
    </View>
  );
}

export function QuestionCard({
  binding,
  session,
  group,
  roles,
}: {
  binding: Binding;
  session: SessionState;
  group: ReturnType<typeof questionGroup>;
  roles: string[];
}) {
  const { project } = useData();
  const readLedger = useRpc(projectLedger);
  const { records, questions, actionableQuestions } = group;
  const first = records.find((r) => r.actionable);
  const requester =
    first &&
    (sameBinding(binding, project.coordinator)
      ? "coordinator"
      : project.issues.some(
            (i) => i.number === first.number && sameBinding(binding, i.owner),
          )
        ? "owner"
        : "session");
  const origin = session.last?.title || roles[0];
  const id = first ? "ask-" + first.number : "question-" + binding.agentId;
  const guards = records.filter((r) => r.actionable);
  const inferred = actionableQuestions.filter(
    (q) => !guards.some((r) => r.match === q),
  );
  const checkIssueScope =
    group.issueNumber !== undefined &&
    !!project.ledgerPath &&
    inferred.length > 0;
  return (
    <Panel accent>
      <Copy small strong>
        {records.length === 1 && !questions.length && first
          ? `Decision requested · #${first.number}`
          : session.state === "current"
            ? `Questions · ${origin}`
            : `Last observed questions · ${origin}`}
      </Copy>
      {records.map((r) => (
        <View key={r.number} style={{ gap: 4 }}>
          {(records.length > 1 || questions.length > 0 || !r.actionable) && (
            <Copy small strong>
              Ledger decision · #{r.number}
            </Copy>
          )}
          <Title>{r.decision.question}</Title>
          <Copy>Requested by {r.decision.requestedBy}</Copy>
          {r.detail && <Copy>{r.detail}</Copy>}
          <Copy small>
            Coordination ledger · {dateLabel(r.decision.observedAt)} ·{" "}
            {r.decision.id}
          </Copy>
          {r.decision.nativeQuestion && !r.actionable && (
            <Copy small>
              The referenced native question could not be confirmed as pending.
            </Copy>
          )}
        </View>
      ))}
      {questions.map((q) => (
        <NativePrompt
          key={JSON.stringify([q.requestId, q.index])}
          question={q}
          issue={records.find((r) => r.match === q)?.number}
          stale={session.state !== "current"}
          repeatPrompt={
            !records.some(
              (r) => r.match === q && r.decision.question === q.question,
            )
          }
        />
      ))}
      {!!questions.length && session.last && (
        <>
          <Copy small>
            Asked in {origin} · {roles.join(" · ")}
          </Copy>
          <Copy small>
            Paseo · {dateLabel(session.last.observedAt)}
            {session.state !== "current" ? " · current status unconfirmed" : ""}
          </Copy>
        </>
      )}
      {questions.length > 0 &&
        session.state === "current" &&
        group.unconfirmedIssueScope && (
          <Copy small>
            Open the project overview to review the originating session.
          </Copy>
        )}
      {group.canOpen && (
        <Conversation
          primary
          role="Requesting session"
          label={`Open requesting ${requester || "session"}`}
          id={id}
          binding={binding}
          questions={actionableQuestions}
          referencedQuestions={guards.flatMap((r) =>
            r.match ? [r.match] : [],
          )}
          expiresAt={
            guards.length
              ? Math.min(...guards.map((r) => Date.parse(r.decision.expiresAt)))
              : undefined
          }
          eligible={
            guards.length || group.needsLedgerOrigin || checkIssueScope
              ? async () => {
                  const fresh = await readLedger({
                    repository: project.repository,
                  });
                  return (
                    fresh.status === "ready" &&
                    (!group.needsLedgerOrigin ||
                      hasCurrentLedgerOrigin(fresh.items, binding)) &&
                    (!checkIssueScope ||
                      inferred.every((q) =>
                        scopeAgrees(fresh.items, group.issueNumber!, q),
                      )) &&
                    sameCurrentDecisions(guards, fresh.items)
                  );
                }
              : undefined
          }
        />
      )}
    </Panel>
  );
}
