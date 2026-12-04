import type { Binding } from "./binding.ts";
import { binding } from "./binding.ts";
import type { LedgerItem } from "./ledger.ts";

export function resolvedOwner(saved?: Binding, item?: LedgerItem) {
  if (!item?.ownerThreadId && !item?.ownerHostId) return saved;
  const recorded = binding.safeParse({
    serverId: item.ownerHostId,
    agentId: item.ownerThreadId,
  });
  if (!recorded.success) return undefined;
  const route = recorded.data;
  if (
    saved &&
    (saved.agentId !== route.agentId || saved.serverId !== route.serverId)
  )
    return undefined;
  return route;
}

export function assignmentRequest(
  repo: string,
  issue: number,
  role: "owner" | "verifier",
  work: string,
) {
  const title = `#${issue} ${work.trim()}`;
  return [
    `Review the ${role} assignment for https://github.com/${repo}/issues/${issue}.`,
    `Requested task title: ${title}`,
    "Use issue-batch-routing to check the current handoff, approved scope, host, worktree and previous creation attempts. Reuse the existing compatible recipient, regardless of title. Reconcile conflicts or unknown results before creating anything.",
    "Only if a separate task is necessary and already authorized, create one with the requested title. Verify both the session and the native list row. On Paseo, name a dedicated workspace as well if its row supplies the visible title. Preserve shared workspace names.",
    `Record the verified host, session and worktree for the ${role} and return the destination. Preserve the primary owner when delegating verification.`,
  ].join("\n");
}

export function completedIssues(
  items: readonly Pick<LedgerItem, "number" | "state">[] | undefined,
  selected?: number,
) {
  return (items ?? [])
    .filter(
      (item) =>
        item.state === "CLOSED" &&
        (selected === undefined || item.number === selected),
    )
    .map((item) => item.number);
}
