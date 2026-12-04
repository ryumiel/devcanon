import type { Binding, Project } from "../shared/settings.ts";
import { resolvedOwner } from "../shared/coordinator-request.ts";
import type { LedgerItem } from "../shared/ledger.ts";
export const sameBinding = (a: Binding | undefined, b: Binding | undefined) =>
  !!a && !!b && a.serverId === b.serverId && a.agentId === b.agentId;

export function projectRoles(
  project: Project,
  items: LedgerItem[],
  inactiveLedger: boolean,
  now = Date.now(),
) {
  const entries: {
    binding: Binding;
    roles: string[];
    issues: number[];
    inactive: boolean;
  }[] = [];
  function add(
    binding: Binding | undefined,
    role: string,
    number?: number,
    inactive = false,
  ) {
    if (!binding) return;
    const entry = entries.find((e) => sameBinding(e.binding, binding));
    if (entry) {
      entry.roles.push(role);
      entry.inactive = entry.inactive && inactive;
      if (number && !entry.issues.includes(number)) entry.issues.push(number);
    } else
      entries.push({
        binding,
        inactive,
        roles: [role],
        issues: number ? [number] : [],
      });
  }
  add(project.mainDiscussion, "Main Discussion");
  add(project.coordinator, "Coordinator");
  for (const issue of project.issues) {
    add(issue.context?.verifier, `#${issue.number} verifier`, issue.number);
    add(
      resolvedOwner(
        issue.owner,
        inactiveLedger
          ? undefined
          : items.find((i) => i.number === issue.number),
      ),
      `#${issue.number} owner`,
      issue.number,
    );
    add(
      issue.context?.focused?.session,
      `#${issue.number} focused discussion`,
      issue.number,
    );
  }
  for (const item of items) {
    const decision = item.decision;
    if (!decision) continue;
    const historical = inactiveLedger || Date.parse(decision.expiresAt) <= now;
    add(
      decision.session,
      `${historical ? "Previously recorded " : ""}#${item.number} decision requester`,
      item.number,
      historical,
    );
  }
  return entries;
}
