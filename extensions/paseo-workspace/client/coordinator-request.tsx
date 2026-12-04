import { useAgents, useComposers, useSettings } from "@getpaseo/plugin/client";
import { useLayoutEffect, useRef, useState } from "react";
import { TextInput, View } from "react-native";
import {
  assignmentRequest,
  cleanupRequest,
  completedIssues,
} from "../shared/coordinator-request.ts";
import { verifyDestination } from "../shared/destination.ts";
import { workspaceSettings } from "../shared/settings.ts";
import { Action, Copy, Panel, Title } from "./overview-ui.tsx";
import { useRoutes } from "./project-actions.tsx";
import { useData, sameBinding, type Issue } from "./project-source.ts";
import { readAgent } from "./read-agent.ts";

export function CoordinatorRequest({
  issue,
  cleanupIssue,
}: {
  issue?: Issue;
  cleanupIssue?: number;
}) {
  const { project, online, host, ledger } = useData();
  const { remember } = useRoutes();
  const settings = useSettings(workspaceSettings);
  const recipient = project.coordinator;
  const composers = useComposers({ agentId: recipient?.agentId ?? "" });
  const [work, setWork] = useState("");
  const [message, setMessage] = useState("");
  const [role, setRole] = useState<"owner" | "verifier">("owner");
  const [expanded, setExpanded] = useState(false);
  const lock = useRef(false);
  const candidates = useAgents({
    where: (agent) => agent.id === recipient?.agentId,
  });
  const eligible =
    online &&
    candidates.length === 1 &&
    candidates[0].hostId === host.id &&
    sameBinding(
      recipient,
      settings.status === "ready"
        ? settings.values.projects.find(
            (p) => p.repository === project.repository,
          )?.coordinator
        : undefined,
    );
  const lifetime = useRef<AbortController | null>(null);
  const latestComposers = useRef(composers);
  useLayoutEffect(() => {
    latestComposers.current = composers;
  }, [composers]);
  const closed = completedIssues(
    ledger.status === "ready" ? ledger.last?.items : undefined,
    cleanupIssue,
  );
  const selectionKey = closed.join(",");
  useLayoutEffect(() => {
    const controller = new AbortController();
    lifetime.current = eligible ? controller : null;
    return () => controller.abort();
  }, [
    eligible,
    host.id,
    project.repository,
    recipient?.agentId,
    settings.status === "ready" ? settings.revision : null,
    issue?.number,
    selectionKey,
    expanded,
    role,
    work,
  ]);
  if (
    !recipient ||
    !online ||
    recipient.serverId !== host.id ||
    (!issue && !closed.length)
  )
    return null;
  const recipientBinding = recipient;
  const label = issue
    ? "Request coordinator routing"
    : cleanupIssue
      ? `Preview cleanup for Issue #${cleanupIssue}`
      : `Preview completed Issue cleanup (${closed.length})`;
  const actionId = issue ? "coordinator-request" : "cleanup-preview";
  const draft = issue
    ? assignmentRequest(project.repository, issue.number, role, work)
    : cleanupRequest(project.repository, closed);
  async function prepare() {
    if (lock.current) return;
    const signal = lifetime.current?.signal;
    if (!signal) {
      setMessage("Coordinator unavailable. Check the host and binding.");
      return;
    }
    lock.current = true;
    try {
      const verified = await verifyDestination(
        recipientBinding,
        host.id,
        online,
        readAgent,
      );
      if (signal.aborted) return;
      const available = latestComposers.current;
      if (verified !== "verified" || available.length !== 1)
        throw Error(
          "Coordinator composer unavailable. Check the host and binding.",
        );
      const composer = available[0];
      if (composer.prompt.length || composer.attachments.length)
        throw Error(
          "The coordinator already has an unsent draft. Finish or clear it first.",
        );
      composer.setPrompt(draft);
      remember(actionId);
      await composer.focus();
    } catch (e) {
      setMessage(
        e instanceof Error ? e.message : "Could not open the coordinator.",
      );
    } finally {
      lock.current = false;
    }
  }
  const Wrapper = issue ? Panel : View;
  return (
    <Wrapper>
      <Action
        id={actionId}
        primary={!issue}
        label={label}
        onPress={() => setExpanded(!expanded)}
      />
      {expanded && (
        <View style={{ gap: 8 }}>
          {issue ? (
            <>
              <Title>Assignment</Title>
              <Action
                label={
                  role === "owner"
                    ? "Role: Issue owner (change to verifier)"
                    : "Role: separate verifier (change to owner)"
                }
                onPress={() => setRole(role === "owner" ? "verifier" : "owner")}
              />
              <TextInput
                accessibilityLabel="Assigned work"
                placeholder="Assigned work"
                value={work}
                maxLength={100}
                onChangeText={setWork}
                style={{ borderWidth: 1, padding: 8 }}
              />
              {work.trim() && (
                <Copy>
                  Task title · #{issue.number} {work.trim()}
                </Copy>
              )}
            </>
          ) : (
            <Copy>
              Review {closed.map((n) => "#" + n).join(", ")} with the
              coordinator. Archive and worktree removal require confirmation of
              the preview.
            </Copy>
          )}
          {!issue || work.trim() ? (
            <Action
              label="Open coordinator draft"
              onPress={() => void prepare()}
            />
          ) : null}
          {message && <Copy>{message}</Copy>}
        </View>
      )}
    </Wrapper>
  );
}
