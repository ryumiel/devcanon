import { useRpc } from "@getpaseo/plugin/client";
import { View } from "react-native";

import { projectLedger, type LedgerItem } from "../shared/ledger.ts";
import { Action, Copy, dateLabel, Panel, Title } from "./overview-ui.tsx";
import { Conversation, useRoutes } from "./project-actions.tsx";
import { sameBinding, useData } from "./project-source.ts";

export function waitLabel(item?: LedgerItem): string | undefined {
  if (!item) return;
  if (item.wait === "owner_result") return "Waiting for owner";
  if (item.wait === "external_event") return "External wait";
  if (item.wait === "user_confirmation") return "Confirmation gate";
  if (item.state === "CLOSED") return "Closed in ledger";

  if (item.state === "OPEN") return "Open in ledger";
}

export function Attention({ issueNumber }: { issueNumber?: number }) {
  const { project, online, ledger, sessions, lookup } = useData();
  const { visit } = useRoutes();
  const readLedger = useRpc(projectLedger);
  const issues = project.issues.filter(
    (i) => issueNumber === undefined || i.number === issueNumber,
  );
  const cards = [];
  if (project.ledgerPath && ledger.status !== "ready") {
    cards.push(
      <Panel accent key="ledger-status">
        <Copy small strong>
          Coordination ledger
        </Copy>
        <Title>
          {ledger.status === "loading"
            ? "Checking the ledger…"
            : "Current workflow state unavailable"}
        </Title>
        <Copy>
          {ledger.last
            ? `Last observed ${dateLabel(ledger.last.observedAt)}. The issue list shows that observation.`
            : "Current decisions and dependencies could not be confirmed."}
        </Copy>
        {ledger.last?.items
          .filter(
            (item) =>
              item.decision &&
              (issueNumber === undefined || issueNumber === item.number),
          )
          .map((item) => (
            <Copy small key={item.number}>
              Previously requested for #{item.number} by{" "}
              {item.decision!.requestedBy} · {item.decision!.question}
            </Copy>
          ))}
      </Panel>,
    );
  }
  for (const issue of issues) {
    const item = ledger.last?.items.find((i) => i.number === issue.number);
    const request = item?.decision;
    const current =
      online &&
      ledger.status === "ready" &&
      item?.state !== "CLOSED" &&
      item?.wait === "user_confirmation";
    if (current && request && Date.parse(request.expiresAt) > Date.now()) {
      const origin = sameBinding(request.session, project.coordinator)
        ? "coordinator"
        : sameBinding(request.session, issue.owner)
          ? "owner"
          : "session";
      cards.push(
        <Panel accent key={"ask" + issue.number}>
          <Copy small strong>
            Decision requested · #{issue.number}
          </Copy>
          <Title>{request.question}</Title>
          <Copy>Requested by {request.requestedBy}</Copy>
          {item.detail && <Copy>{item.detail}</Copy>}
          <Copy small>
            Coordination ledger · {dateLabel(request.observedAt)}
          </Copy>
          <Conversation
            primary
            role="Requesting session"
            label={`Open requesting ${origin}`}
            id={"ask-" + issue.number}
            binding={request.session}
            eligible={async () => {
              const fresh = await readLedger({
                repository: project.repository,
              });
              const row = fresh.items.find((i) => i.number === issue.number);
              const next = row?.decision;
              return (
                fresh.status === "ready" &&
                row?.state !== "CLOSED" &&
                row?.wait === "user_confirmation" &&
                !!next &&
                next.id === request.id &&
                next.question === request.question &&
                next.requestedBy === request.requestedBy &&
                next.observedAt === request.observedAt &&
                next.expiresAt === request.expiresAt &&
                Date.parse(next.expiresAt) > Date.now() &&
                sameBinding(request.session, next.session)
              );
            }}
          />
        </Panel>,
      );
    }
  }
  let unread = 0;
  for (const session of sessions) {
    if (issueNumber !== undefined && !session.issues.includes(issueNumber))
      continue;
    const { state, last, resolved } = lookup(session.binding);
    if (state !== "current") unread++;
    if (!last) continue;
    const origin = last.title ?? session.roles[0];
    const roles = session.roles.join(" · ");
    for (const request of last.permissions) {
      cards.push(
        <Panel accent key={JSON.stringify([session.binding, request.id])}>
          <Copy small strong>
            {state === "current"
              ? "Permission request"
              : "Last observed permission"}{" "}
            · {roles}
          </Copy>
          <Title>{request.title}</Title>
          <Copy>Requested in {origin}</Copy>
          {request.description && <Copy>{request.description}</Copy>}
          {request.command && <Copy>Command · {request.command}</Copy>}
          {request.path && <Copy>Path · {request.path}</Copy>}
          <Copy small>
            Paseo · {dateLabel(last.observedAt)}
            {state !== "current" ? " · current status unconfirmed" : ""}
          </Copy>
          {state === "current" && (
            <Conversation
              primary
              label="Open requesting session"
              role="Requesting session"
              id={"permission-" + session.binding.agentId + "-" + request.id}
              binding={session.binding}
              permission={request.id}
            />
          )}
        </Panel>,
      );
    }
    if (last.totalPermissions > last.permissions.length)
      cards.push(
        <Copy key={"more" + session.binding.agentId} small>
          Additional permissions were recorded in {origin}.
        </Copy>,
      );
    if (resolved && state === "current")
      cards.push(
        <Panel accent key={"resolved" + session.binding.agentId}>
          <Copy small strong>
            Permissions · {roles}
          </Copy>
          <Title>No pending permissions in {origin}</Title>
          <Copy>
            The previous request cleared. Task completion is unconfirmed by this
            observation.
          </Copy>
          <Copy small>Paseo · {dateLabel(last.observedAt)}</Copy>
        </Panel>,
      );
  }
  const withEvidence = issues.filter((i) => i.context?.evidence);
  if (cards.length === 0 && withEvidence.length && !issueNumber) {
    for (const issue of withEvidence)
      cards.push(
        <Panel key={issue.number} accent>
          <Copy small strong>
            Reported evidence · #{issue.number}
          </Copy>
          <Title>{issue.context!.evidence!.label}</Title>
          {issue.context?.nextActor && (
            <Copy>Next actor · {issue.context.nextActor}</Copy>
          )}
          <Copy small>
            Handoff observed {dateLabel(issue.context!.observedAt)}
          </Copy>
          <Action
            primary
            id={"result-" + issue.number}
            label="Review evidence"
            onPress={() =>
              visit(issue.number, "evidence", "result-" + issue.number)
            }
          />
        </Panel>,
      );
  }
  if (!cards.length && issueNumber === undefined && ledger.status === "ready") {
    for (const item of ledger.last?.items ?? []) {
      if (!item.evidence.length) continue;
      cards.push(
        <Panel accent key={"receipt" + item.number}>
          <Copy small strong>
            Ledger evidence · #{item.number}
          </Copy>
          <Title>{item.evidence[0].label}</Title>
          {item.next && <Copy>Next action · {item.next}</Copy>}
          {item.actor && <Copy>Next actor · {item.actor}</Copy>}
          <Copy small>
            Ledger observed {dateLabel(ledger.last!.observedAt)}
          </Copy>
          <Action
            primary
            id={"receipt-" + item.number}
            label="Review evidence"
            onPress={() =>
              visit(item.number, "evidence", "receipt-" + item.number)
            }
          />
        </Panel>,
      );
    }
  }
  if (!cards.length && issueNumber !== undefined && !unread) return null;
  if (!cards.length && !project.issues.length) {
    cards.push(
      <Panel accent key="empty">
        <Copy small strong>
          Project intake
        </Copy>
        <Title>What would you like to investigate?</Title>
        <Copy>Start in Main Discussion before registering an issue.</Copy>
        <Conversation
          role="Main Discussion"
          id="intake-main"
          binding={project.mainDiscussion}
          primary
        />
      </Panel>,
    );
  } else if (!cards.length)
    cards.push(
      <Panel accent key="quiet">
        <Copy small strong>
          Human attention
        </Copy>
        <Title>
          {unread
            ? "Some sessions are unavailable"
            : sessions.length
              ? "No current request observed"
              : "No decision source connected"}
        </Title>
        <Copy>
          {unread
            ? "Current permissions could not be confirmed for every bound conversation."
            : sessions.length
              ? "Review issue progress and reported evidence below."
              : "Open an issue to inspect its sources and configured roles."}
        </Copy>
      </Panel>,
    );
  return (
    <View style={{ gap: 12 }}>
      <Title>Needs attention</Title>
      {cards}
      {unread > 0 && cards.length > 0 && (
        <Copy small>
          {unread} bound{" "}
          {unread === 1 ? "conversation has" : "conversations have"} unconfirmed
          permission state.
        </Copy>
      )}
    </View>
  );
}
