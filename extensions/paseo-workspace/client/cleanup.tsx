import { useRpc } from "@getpaseo/plugin/client";
import { useLayoutEffect, useRef, useState } from "react";
import { Pressable, View } from "react-native";
import {
  cleanupPreview,
  cleanupExecute,
  type CleanupRow,
} from "../shared/cleanup.ts";
import { completedIssues } from "../shared/coordinator-request.ts";
import { useData } from "./project-source.ts";
import { Action, Copy, Panel, Title } from "./overview-ui.tsx";
import { Conversation } from "./project-actions.tsx";

export function CompletedCleanup({ issueNumber }: { issueNumber?: number }) {
  const { project, online, ledger, sourceKey, refresh } = useData();
  const preview = useRpc(cleanupPreview),
    execute = useRpc(cleanupExecute);
  const closed = completedIssues(
    ledger.status === "ready" ? ledger.last?.items : undefined,
    issueNumber,
  );
  const [rows, setRows] = useState<CleanupRow[] | null>(null);
  const [selected, select] = useState<string[]>([]);
  const [review, setReview] = useState(false);
  const [message, report] = useState("");
  const [busy, setBusy] = useState(false);
  const epoch = useRef(0),
    lock = useRef(false);
  useLayoutEffect(() => {
    setRows(null);
    select([]);
    setReview(false);
    report("");
    setBusy(false);
    lock.current = false;
    return () => {
      epoch.current++;
    };
  }, [sourceKey, refresh, online, issueNumber, closed.join(",")]);
  if (!closed.length || !online) return null;
  const repository = project.repository;
  async function run(confirm: boolean) {
    if (lock.current || (confirm && (!review || !selected.length))) return;
    const turn = epoch.current;
    lock.current = true;
    setBusy(true);
    report("");
    try {
      if (!confirm) {
        const snapshots: CleanupRow[] = [];
        for (const issue of closed) {
          if (turn !== epoch.current) return;
          const result = await preview({ repository, issue });
          snapshots.push(...result.rows);
        }
        if (turn === epoch.current) setRows(snapshots);
        return;
      }
      // One request per confirmed target keeps independent completions visible
      // across the native client's per-request deadline.
      let current = [...(rows ?? [])];
      setReview(false);
      for (const target of current.filter((r) => selected.includes(r.key))) {
        if (turn !== epoch.current) return;
        let replacement: CleanupRow[];
        try {
          const result = await execute({
            repository,
            issue: target.issue,
            confirmed: true,
            selections: [target.key],
          });
          replacement = result.rows;
        } catch {
          replacement = [
            {
              ...target,
              key: "",
              status: "held",
              reason:
                "Result unconfirmed. Refresh the preview to reconcile before retrying.",
            },
          ];
        }
        if (turn !== epoch.current) return;
        current = current.flatMap((r) =>
          r.key === target.key ? replacement : [r],
        );
        setRows(current);
      }
      report("Cleanup results");
    } catch (e) {
      if (turn === epoch.current) {
        setRows(null);
        report(
          e instanceof Error
            ? e.message
            : "Cleanup unavailable. Refresh the preview.",
        );
      }
    } finally {
      if (turn === epoch.current) {
        lock.current = false;
        setBusy(false);
        select([]);
        setReview(false);
      }
    }
  }
  return (
    <View style={{ gap: 8 }}>
      {!busy && (
        <Action
          primary
          id="cleanup-preview"
          label={
            rows
              ? "Refresh cleanup preview"
              : issueNumber
                ? `Preview cleanup for Issue #${issueNumber}`
                : `Preview completed Issue cleanup (${closed.length})`
          }
          onPress={() => void run(false)}
        />
      )}
      {busy && (
        <Copy>
          {selected.length
            ? "Checking and retiring selected resources…"
            : "Checking cleanup targets…"}
        </Copy>
      )}
      {!!message && <Title>{message}</Title>}
      {!rows && !!message && (
        <Conversation
          binding={project.coordinator}
          role="Coordinator"
          label="Discuss exception with coordinator"
          id="cleanup-exception"
        />
      )}
      {rows && (
        <>
          <Title>
            {review ? "Confirm selected resources" : "Cleanup targets"}
          </Title>
          {!rows.length && <Copy>No completed Issues in this scope.</Copy>}
          {rows
            .filter((r) => !review || selected.includes(r.key))
            .map((r) => (
              <Panel key={r.issue + "/" + r.session}>
                <Title>
                  #{r.issue} {r.role} · {r.status}
                </Title>
                {!!r.session && (
                  <>
                    <Copy>Session · {r.session}</Copy>
                    <Copy>Workspace · {r.workspace}</Copy>
                    <Copy>Worktree · {r.checkout}</Copy>
                    <Copy>Local branch · {r.branch ?? "detached"}</Copy>
                    <Copy>Expected commit · {r.head}</Copy>
                  </>
                )}
                {!!r.reason && <Copy>{r.reason}</Copy>}
                {(r.status !== "eligible" || !!r.reason) &&
                  r.outcomes.map((s) => <Copy key={s}>{s}</Copy>)}
                {!busy && !review && r.status === "eligible" && (
                  <Pressable
                    disabled={
                      !selected.includes(r.key) && selected.length >= 100
                    }
                    accessibilityRole="checkbox"
                    accessibilityLabel={`Select #${r.issue} ${r.role}`}
                    accessibilityState={{ checked: selected.includes(r.key) }}
                    onPress={() =>
                      select((s) =>
                        s.includes(r.key)
                          ? s.filter((k) => k !== r.key)
                          : [...s, r.key],
                      )
                    }
                    style={{ paddingVertical: 12 }}
                  >
                    <Copy>
                      {selected.includes(r.key)
                        ? "☑ Selected"
                        : "☐ Select target"}
                    </Copy>
                  </Pressable>
                )}
              </Panel>
            ))}
          {!busy && !review && selected.length > 0 && (
            <Action
              primary
              label={`Review selection (${selected.length})`}
              onPress={() => setReview(true)}
            />
          )}
          {review && !busy && (
            <>
              <Copy>
                Archive the listed sessions and workspaces and remove the listed
                worktrees and local branches.
              </Copy>
              <Action
                primary
                label={`Confirm and execute (${selected.length})`}
                onPress={() => void run(true)}
              />
              <Action
                label="Change selection"
                onPress={() => setReview(false)}
              />
            </>
          )}
          {!review && rows.some((r) => r.status === "held") && (
            <Conversation
              binding={project.coordinator}
              role="Coordinator"
              label="Discuss exception with coordinator"
              id="cleanup-exception"
            />
          )}
        </>
      )}
    </View>
  );
}
