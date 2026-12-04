import { useComposers, useSettings } from "@getpaseo/plugin/client";
import { useLayoutEffect, useRef, useState } from "react";
import { TextInput, View } from "react-native";
import {
  assignmentRequest,
  cleanupRequest,
} from "../shared/coordinator-request.ts";
import { verifyDestination } from "../shared/destination.ts";
import { workspaceSettings } from "../shared/settings.ts";
import { Action, Copy, Panel, Title } from "./overview-ui.tsx";
import { useRoutes } from "./project-actions.tsx";
import { useData, sameBinding, type Issue } from "./project-source.ts";
import { readAgent } from "./read-agent.ts";

export function CoordinatorRequest({ issue }: { issue?: Issue }) {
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
  const current = useRef(false);
  useLayoutEffect(() => {
    current.current =
      online &&
      sameBinding(
        recipient,
        settings.status === "ready"
          ? settings.values.projects.find(
              (p) => p.repository === project.repository,
            )?.coordinator
          : undefined,
      );
    return () => {
      current.current = false;
    };
  }, [recipient, settings, online, project.repository]);
  const closed =
    ledger.status === "ready"
      ? (ledger.last?.items
          .filter((i) => i.state === "CLOSED")
          .map((i) => i.number) ?? [])
      : [];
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
    : "Preview completed Issue cleanup";
  const draft = issue
    ? assignmentRequest(project.repository, issue.number, role, work)
    : cleanupRequest(project.repository, closed);
  async function prepare() {
    if (lock.current) return;
    lock.current = true;
    try {
      const verified = await verifyDestination(
        recipientBinding,
        host.id,
        online,
        readAgent,
      );
      if (!current.current || verified !== "verified" || composers.length !== 1)
        throw Error(
          "Coordinator composer unavailable. Check the host and binding.",
        );
      const composer = composers[0];
      if (composer.prompt.trim())
        throw Error(
          "The coordinator already has an unsent draft. Finish or clear it first.",
        );
      composer.setPrompt(draft);
      remember("coordinator-request");
      await composer.focus();
    } catch (e) {
      setMessage(
        e instanceof Error ? e.message : "Could not open the coordinator.",
      );
    } finally {
      lock.current = false;
    }
  }
  return (
    <Panel>
      <Action
        id="coordinator-request"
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
    </Panel>
  );
}
