import { Pressable, Text, View } from "react-native";
import { contextDestination, type ContextRole } from "../shared/context.ts";
import { githubUrl } from "../shared/settings.ts";
import { Attention, waitLabel } from "./attention.tsx";
import {
  Action,
  Copy,
  dateLabel,
  forest,
  ink,
  line,
  muted,
  Panel,
  SourceLink,
  Stamp,
  Title,
} from "./overview-ui.tsx";
import { Conversation, useRoutes, type Detail } from "./project-actions.tsx";
import { type Issue, useData, useMetadata } from "./project-source.ts";

import { CompletedCleanup } from "./cleanup.tsx";
import { CoordinatorRequest } from "./coordinator-request.tsx";
import { resolvedOwner } from "../shared/coordinator-request.ts";
import { useRpc } from "@getpaseo/plugin/client";
import { projectLedger } from "../shared/ledger.ts";
import { sameBinding } from "./project-roles.ts";
import { questionGroup } from "./question-group.ts";

export function IssueRow({
  issue,
  compact,
}: {
  issue: Issue;
  compact: boolean;
}) {
  const { project, projects, ledger, lookup, sessions } = useData();
  const { visit } = useRoutes();
  const metadata = useMetadata(issue.number);
  const item = ledger.last?.items.find((i) => i.number === issue.number);
  const owner = lookup(
    resolvedOwner(issue.owner, ledger.status === "ready" ? item : undefined),
  );
  const title =
    metadata.last?.title ??
    item?.title ??
    item?.scope ??
    issue.context?.scope ??
    `Issue #${issue.number}`;
  const status = waitLabel(item);
  const observations = sessions
    .filter((s) => s.issues.includes(issue.number))
    .map((s) => lookup(s.binding));
  const permission = observations.some(
    (s) => s.state === "current" && s.last?.totalPermissions,
  )
    ? "Permission pending"
    : observations.some((s) => s.state === "current" && s.resolved)
      ? "Permission cleared"
      : undefined;
  const groups = sessions
    .filter((s) => s.issues.includes(issue.number))
    .map((s) =>
      questionGroup(
        project,
        s.binding,
        ledger.last?.items ?? [],
        lookup(s.binding),
        issue.number,
        projects,
        Date.now(),
        ledger.status === "ready",
      ),
    );
  const liveRequest = groups.some((g) => g.records.some((r) => r.actionable));
  const nativeQuestion = groups.some((g) => g.actionableQuestions.length > 0);
  const workflowChip = liveRequest
    ? "Decision needed"
    : nativeQuestion
      ? "Question pending"
      : item?.predecessor
        ? `Depends on #${item.predecessor}`
        : !item?.wait && item?.next && item.state !== "CLOSED"
          ? "Next action"
          : status;
  const chip =
    permission ??
    workflowChip ??
    (issue.context?.evidence ? "Evidence reported" : metadata.last?.state) ??
    "Configured";
  const id = `issue-${issue.number}`;
  const sourceTitle =
    !metadata.last && (item?.title || item?.scope)
      ? ledger.status === "ready"
        ? "Ledger"
        : "Last observed ledger"
      : !metadata.last && issue.context?.scope
        ? "Handoff"
        : undefined;
  const unresolved =
    ledger.status === "ready" &&
    (item?.ownerHostId || item?.ownerThreadId) &&
    !resolvedOwner(issue.owner, item);
  const ownerLabel = unresolved
    ? "Owner route unresolved"
    : owner.last?.title
      ? `Owner · ${owner.last.title}`
      : issue.owner
        ? "Owner bound"
        : item?.ownerThreadId
          ? "Owner recorded in ledger"
          : "Owner unbound";
  const githubStatus =
    metadata.status === "unavailable"
      ? "GitHub details unavailable"
      : metadata.status === "ready" && metadata.last
        ? `GitHub ${metadata.last.state}`
        : "Loading GitHub details…";
  const lastObserved =
    metadata.last && metadata.status !== "ready"
      ? `GitHub last observed ${metadata.last.state} · ${dateLabel(metadata.last.observedAt)}`
      : undefined;
  const label = [
    `#${issue.number}`,
    title,
    sourceTitle,
    chip,
    ownerLabel,
    githubStatus,
    lastObserved,
    item?.detail,
    item?.next,
  ]
    .filter(Boolean)
    .join(" · ");
  const number = (
    <Text style={{ fontSize: 13, color: muted, fontVariant: ["tabular-nums"] }}>
      #{issue.number}
    </Text>
  );
  const badge = (
    <Stamp>
      {!permission &&
      !nativeQuestion &&
      ((workflowChip && ledger.status !== "ready") ||
        (!workflowChip &&
          !issue.context?.evidence &&
          metadata.last &&
          metadata.status !== "ready"))
        ? "Last observed · "
        : ""}
      {chip}
    </Stamp>
  );
  return (
    <Pressable
      nativeID={id}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={() => visit(issue.number, "issue", id)}
      style={({ pressed }) => ({
        borderTopWidth: 1,
        borderTopColor: line,
        paddingVertical: 13,
        minHeight: 54,
        flexDirection: compact ? "column" : "row",
        alignItems: compact ? "stretch" : "center",
        gap: 8,
        backgroundColor: pressed ? "#f1f5ef" : "transparent",
      })}
    >
      {compact ? (
        <View
          style={{
            flexDirection: "row",
            justifyContent: "space-between",
            gap: 6,
            alignItems: "center",
          }}
        >
          {number}
          {badge}
        </View>
      ) : (
        number
      )}
      <View style={{ flex: compact ? undefined : 1, minWidth: 0, gap: 3 }}>
        <Text style={{ fontWeight: "700", fontSize: 15, color: ink }}>
          {title}
        </Text>
        {item?.next && <Copy small>{item.next}</Copy>}
        <Copy small>
          {sourceTitle ? sourceTitle + " · " : ""}
          {ownerLabel} · {githubStatus}
        </Copy>
        {item?.detail && !liveRequest && <Copy small>{item.detail}</Copy>}
        {item?.decision && (
          <Copy small>
            {ledger.status === "ready" &&
            Date.parse(item.decision.expiresAt) > Date.now()
              ? "Requester"
              : "Last recorded requester"}{" "}
            · {item.decision.requestedBy}
          </Copy>
        )}
        {lastObserved && <Copy small>{lastObserved}</Copy>}
      </View>
      {!compact && (
        <View style={{ flexShrink: 1, maxWidth: "30%" }}>{badge}</View>
      )}
      {!compact && (
        <Text accessible={false} style={{ color: forest }}>
          ›
        </Text>
      )}
    </Pressable>
  );
}

const roleNames: Record<ContextRole, string> = {
  main: "Main Discussion",
  owner: "owner",
  focused: "focused discussion",
  coordinator: "coordinator",
};

function OwnerConversation({
  issue,
  returning = false,
}: {
  issue: Issue;
  returning?: boolean;
}) {
  const { project, ledger } = useData();
  const item = ledger.last?.items.find((i) => i.number === issue.number);
  const confirmedOwner = resolvedOwner(
    issue.owner,
    ledger.status === "ready" ? item : undefined,
  );
  const readLedger = useRpc(projectLedger);
  async function verifyOwner() {
    if (!project.ledgerPath) return !!issue.owner;
    const current = await readLedger({ repository: project.repository });
    return (
      current.status === "ready" &&
      sameBinding(
        confirmedOwner,
        resolvedOwner(
          issue.owner,
          current.items.find((i) => i.number === issue.number),
        ),
      )
    );
  }
  if (project.ledgerPath && ledger.status !== "ready")
    return (
      <Copy small>
        Owner route unavailable · refresh the coordination ledger.
      </Copy>
    );
  if (!confirmedOwner && (item?.ownerThreadId || item?.ownerHostId))
    return (
      <Copy small>
        Owner route unresolved · reconcile the configured and recorded handoff.
      </Copy>
    );
  return (
    <Conversation
      role="Owner"
      id={returning ? "return-owner" : "detail-owner"}
      label={returning ? "Open current owner" : undefined}
      binding={confirmedOwner}
      eligible={verifyOwner}
    />
  );
}

function ReturnTo({ issue, role }: { issue: Issue; role?: ContextRole }) {
  const { project } = useData();
  return role ? (
    <View>
      <Copy small>Recorded return role · {roleNames[role]}</Copy>
      {role === "owner" ? (
        <OwnerConversation issue={issue} returning />
      ) : (
        <Conversation
          binding={contextDestination(project, issue, role)}
          role={roleNames[role]}
          label={`Open current ${roleNames[role]}`}
          id={"return-" + role}
        />
      )}
    </View>
  ) : (
    <Copy small>Return destination unrecorded.</Copy>
  );
}

export function IssueDetail({
  issue,
  detail,
  compact,
}: {
  issue: Issue;
  detail: Detail;
  compact: boolean;
}) {
  const { project, ledger } = useData();
  const { visit } = useRoutes();
  const meta = useMetadata(issue.number);
  const ctx = issue.context;
  const item = ledger.last?.items.find((i) => i.number === issue.number);
  const focus = ctx?.focused;
  const evidence = ctx?.evidence;
  const fresh = ledger.status === "ready";
  const observation = ctx && (
    <>
      <Copy small>Operator handoff · observed {dateLabel(ctx.observedAt)}</Copy>
      <SourceLink url={ctx.sourceUrl} label="Open handoff source" />
    </>
  );
  const openEvidence = (
    <Action
      arrow
      id="detail-evidence"
      label="Review evidence"
      onPress={() => visit(issue.number, "evidence", "detail-evidence")}
    />
  );
  if (detail === "evidence" && (evidence || item?.evidence.length))
    return (
      <Panel>
        <Copy small strong>
          Issue #{issue.number} · Evidence
        </Copy>
        <Title hero compact={compact}>
          {evidence?.label ?? item?.title ?? "Ledger evidence"}
        </Title>
        {evidence && (
          <>
            {evidence.summary && <Copy>{evidence.summary}</Copy>}
            <SourceLink url={evidence.url} label="Open evidence source" />
            {observation}
          </>
        )}
        {item && (
          <>
            <Copy small>
              Coordination ledger · {fresh ? "observed" : "last observed"}{" "}
              {dateLabel(ledger.last!.observedAt)}
            </Copy>
            {item.actor && <Copy>Next actor · {item.actor}</Copy>}
            {item.next && <Copy>Next action · {item.next}</Copy>}
            {item.evidence.map((ev, i) =>
              ev.url ? (
                <SourceLink key={i} label={ev.label} url={ev.url} />
              ) : (
                <Copy key={i}>{ev.label}</Copy>
              ),
            )}
          </>
        )}
        {ctx?.nextActor && <Copy>Next actor · {ctx.nextActor}</Copy>}
        <ReturnTo issue={issue} role={ctx?.returnTo} />
      </Panel>
    );
  if (detail === "focused" && focus)
    return (
      <Panel>
        <Copy small strong>
          Issue #{issue.number} · Focused discussion
        </Copy>
        <Title hero compact={compact}>
          {focus.purpose}
        </Title>
        <Copy>Original question · {focus.question}</Copy>
        {focus.constraints && <Copy>Constraints · {focus.constraints}</Copy>}
        <Copy>
          {focus.conclusion
            ? `Reported conclusion · ${focus.conclusion}`
            : "Conclusion unrecorded."}
        </Copy>
        {observation}
        <Attention issueNumber={issue.number} />
        <Conversation
          role="Focused discussion"
          binding={focus.session}
          id="focused-session"
        />
        {evidence && openEvidence}
        <ReturnTo issue={issue} role={focus.returnTo} />
      </Panel>
    );
  return (
    <View style={{ gap: 16 }}>
      <View style={{ gap: 6 }}>
        <Copy small strong>
          {project.repository} · Issue #{issue.number}
        </Copy>
        <Title hero compact={compact}>
          {meta.last?.title ?? item?.title ?? `Issue #${issue.number}`}
        </Title>
      </View>
      <CompletedCleanup key={`cleanup-${issue.number}`} issueNumber={issue.number} />
      <Attention issueNumber={issue.number} />
      <Panel>
        <Title>Issue workflow</Title>
        {item ? (
          <>
            <Copy small>
              Coordination ledger · {fresh ? "observed" : "last observed"}{" "}
              {dateLabel(ledger.last!.observedAt)}
            </Copy>
            <Stamp>{waitLabel(item) ?? "Workflow state unspecified"}</Stamp>
            {item.ownerThreadId && (
              <Copy small>
                Ledger owner ·{" "}
                {item.ownerHostId ? item.ownerHostId + " / " : ""}
                {item.ownerThreadId}
              </Copy>
            )}
            {item.scope && <Copy>Scope · {item.scope}</Copy>}
            {item.detail && <Copy>{item.detail}</Copy>}
            {item.predecessor && <Copy>Depends on #{item.predecessor}</Copy>}
            {item.actor && <Copy>Next actor · {item.actor}</Copy>}
            {item.next && <Copy>Next action · {item.next}</Copy>}
            {item.handoff && (
              <SourceLink url={item.handoff} label="Open ledger handoff" />
            )}
            {item.state && <Copy small>Ledger issue state · {item.state}</Copy>}
            {item.wait && meta.last?.state === "closed" && (
              <Copy>
                At {dateLabel(meta.last.observedAt)}, GitHub listed this issue
                as closed. At {dateLabel(ledger.last!.observedAt)}, the
                coordination ledger listed a wait.
              </Copy>
            )}
          </>
        ) : (
          <Copy small>
            {project.ledgerPath
              ? fresh
                ? "No ledger item for this issue."
                : "Current ledger state unavailable."
              : "No coordination ledger configured."}
          </Copy>
        )}
        {ctx && (
          <>
            {ctx.scope && <Copy>Delegated scope · {ctx.scope}</Copy>}
            {ctx.nextActor && <Copy>Next actor · {ctx.nextActor}</Copy>}
            {observation}
          </>
        )}
        {(evidence || !!item?.evidence.length) && openEvidence}
        {ctx?.returnTo && <ReturnTo issue={issue} role={ctx.returnTo} />}
      </Panel>
      <Panel>
        <Title>Conversations</Title>
        <OwnerConversation issue={issue} />
        <CoordinatorRequest key={issue.number} issue={issue} />
        {focus && (
          <Action
            id="detail-focus"
            arrow
            label="View focused discussion"
            onPress={() => visit(issue.number, "focused", "detail-focus")}
          />
        )}
        {ctx?.verifier && (
          <Conversation
            role="Verifier"
            id="detail-verifier"
            binding={ctx.verifier}
          />
        )}
        {project.coordinator && (
          <Conversation
            role="Coordinator"
            id="detail-coordinator"
            binding={project.coordinator}
          />
        )}
        <Conversation
          role="Main Discussion"
          id="detail-main"
          binding={project.mainDiscussion}
        />
      </Panel>
      <Panel>
        <Title>GitHub issue</Title>
        {meta.last ? (
          <>
            <Copy small>
              GitHub · {meta.last.state} ·{" "}
              {meta.status === "ready" ? "observed" : "last observed"}{" "}
              {dateLabel(meta.last.observedAt)}
            </Copy>
            {meta.last.author && <Copy>Opened by {meta.last.author}</Copy>}
            {meta.last.scope && (
              <>
                <Copy small strong>
                  Issue description excerpt
                </Copy>
                <Copy>{meta.last.scope}</Copy>
              </>
            )}
          </>
        ) : (
          <Copy small>
            {meta.status === "loading"
              ? "Loading GitHub details…"
              : "GitHub details unavailable"}
          </Copy>
        )}
        <SourceLink
          url={githubUrl(project.repository, issue.number)}
          label="Open issue on GitHub"
        />
      </Panel>
    </View>
  );
}
