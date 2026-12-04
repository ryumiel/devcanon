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

export function cleanupRequest(repo: string, numbers: number[]) {
  return [
    `Preview completed Issue cleanup for ${repo}: ${numbers.map((n) => "#" + n).join(", ")}.`,
    "Preview only. For each selected Issue, recheck live tracker/PR, terminal owner and handoff, outstanding work and active consumers using issue-batch-routing. List the exact session, dedicated native workspace row, registered worktree, local branch, expected commit, and any hold. Preserve dirty, shared, protected and uncertain targets.",
    "Show the eligible selections and state whether the local branch will also be deleted and wait for explicit confirmation of that plan. After confirmation revalidate each selection, archive the terminal conversation and run git-workspace-cleanup in selected-target mode outside the checkout. Reconcile any previously issued host operation before Git cleanup. After checking the selected path and Git registration are absent and recording the branch outcome, archive only the confirmed residual workspace ID with no remaining active sessions, terminals or schedules. Verify the row disappeared. Hold shared workspaces. Native removal of an existing checkout requires its own approved plan. Never use repository-wide or forced cleanup. Reconcile partial results before retrying. Report conversation archive, native workspace row, worktree removal and local branch disposition separately per Issue.",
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
