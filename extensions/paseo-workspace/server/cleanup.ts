import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rmdir, writeFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { z } from "zod";
import type { CleanupRow } from "../shared/cleanup.ts";
import type { Project } from "../shared/settings.ts";
import {
  archiveSession,
  archiveWorkspace,
  exists,
  facts,
  gitPlan,
  GitHold,
  releaseKey,
  requireFact,
  trustedHost,
  type Facts,
  type Host,
  type Release,
} from "./cleanup-host.ts";
import { readProjectLedger } from "./read-ledger.ts";
const stages = ["session", "git", "workspace"] as const;
type Stage = (typeof stages)[number];
const journal = z.strictObject({
  identity: z.string().nullable().optional(),
  git: z.object({ tree: z.string(), branch: z.string() }).optional(),
  done: z.array(z.enum(stages)),
  pending: z.enum(stages).nullable(),
});
type Journal = z.infer<typeof journal>;
const tickets = new Map<
  string,
  {
    binding: string;
    row: CleanupRow;
    until: number;
    scope: string;
    identity: string | null;
  }
>();
const file = (h: Host, r: Release) =>
  join(h.directory, releaseKey(h, r) + ".json");
async function read(h: Host, r: Release): Promise<Journal> {
  return (await exists(file(h, r)))
    ? journal.parse(JSON.parse(await readFile(file(h, r), "utf8")))
    : { done: [], pending: null };
}
async function save(h: Host, r: Release, j: Journal) {
  const dest = file(h, r),
    tmp = dest + "." + randomUUID();
  await writeFile(tmp, JSON.stringify(j), {
    flag: "wx",
    mode: 0o600,
    flush: true,
  });
  await rename(tmp, dest);
}
function observed(stage: Stage, f: Facts) {
  return stage === "session"
    ? f.archived
    : stage === "git"
      ? f.treeAbsent && f.branchAbsent
      : f.workspaceAbsent;
}
function outcomes(j: Journal, r: Release) {
  return [
    `Session · ${j.done.includes("session") ? "archived" : "not confirmed"}`,
    `Worktree · ${j.done.includes("git") ? "removed" : (j.git?.tree ?? "not confirmed")}`,
    `Local branch · ${!r.branch ? "detached" : j.done.includes("git") ? "removed" : (j.git?.branch ?? "not confirmed")}`,
    `Workspace · ${j.done.includes("workspace") ? "archived" : "not confirmed"}`,
  ];
}
function reason(e: unknown) {
  if (e instanceof Error && !("cmd" in e) && !(e instanceof z.ZodError))
    return e.message.slice(0, 240);
  return "Could not verify the host, tracker or selected Git operation.";
}
function held(issue: number, message: string): CleanupRow {
  return {
    issue,
    role: "",
    session: "",
    workspace: "",
    checkout: "",
    branch: null,
    head: "",
    key: "",
    status: "held",
    reason: message,
    outcomes: [],
  };
}
async function inspect(h: Host, r: Release, j: Journal) {
  const f = await facts(h, r);
  requireFact(
    !f.identity || !j.identity || f.identity === j.identity,
    "Checkout registration changed after cleanup began.",
  );
  for (const s of j.done)
    requireFact(
      observed(s, f),
      "A previously retired resource reappeared. Reconcile before continuing.",
    );
  if (f.treeAbsent && !j.done.includes("git") && j.pending !== "git")
    throw Error("Checkout disappeared before a recorded Git operation.");
  if (j.pending)
    requireFact(
      observed(j.pending, f) ||
        (j.pending === "git" &&
          j.git?.tree === "removed" &&
          ["retained", "failed"].includes(j.git.branch) &&
          f.archived &&
          f.treeAbsent &&
          !f.branchAbsent),
      "A previous operation is unconfirmed. Reconcile it with the coordinator.",
    );
  if (!j.done.length && !j.pending)
    requireFact(
      !f.archived && !f.treeAbsent && !f.workspaceAbsent,
      "The original release no longer matches the live resources.",
    );
  return f;
}
type ReadProjects = () => Promise<Project[]>;
export async function cleanup(
  readProjects: ReadProjects,
  api: PluginHandlerContext["paseo"],
  repository: string,
  issue?: number,
  selections?: string[],
) {
  const projects = await readProjects();
  const project = projects.find((p) => p.repository === repository);
  requireFact(project, "Project unavailable.");
  const numbers = project.issues
    .filter((i) => issue === undefined || i.number === issue)
    .map((i) => i.number);

  const ledger = await readProjectLedger(project);
  const requested = numbers.filter((n) =>
    ledger.items.some((i) => i.number === n && i.state === "CLOSED"),
  );
  if (selections)
    requireFact(
      ledger.status === "ready",
      "Coordination ledger unavailable. Refresh the preview.",
    );
  if (ledger.status !== "ready")
    return {
      rows: numbers.map((n) => held(n, "Coordination ledger unavailable.")),
    };
  let h: Host;
  try {
    h = await trustedHost(project, projects, api);
  } catch (e) {
    if (selections) throw Error(reason(e));
    return { rows: requested.map((n) => held(n, reason(e))) };
  }
  const scope = JSON.stringify([h.serverId, repository, issue ?? null]);
  for (const [key, t] of tickets)
    if (t.until <= Date.now()) tickets.delete(key);
  const selected =
    selections &&
    new Map(
      selections.map((key) => {
        const t = tickets.get(key);
        requireFact(
          t && t.scope === scope,
          "Preview expired. Refresh the preview.",
        );
        return [t.binding, t] as const;
      }),
    );
  let releases = h.config.releases.filter((r) => requested.includes(r.issue));
  if (selected) {
    releases = releases.filter((r) => selected.has(releaseKey(h, r)));
  }
  const lock = join(dirname(dirname(h.directory)), "executing");
  if (selected)
    await mkdir(lock, { mode: 0o700 }).catch(() => {
      throw Error("Another cleanup is running or needs reconciliation.");
    });
  try {
    if (selected) for (const k of selections!) tickets.delete(k);
    const rows: CleanupRow[] = [];
    if (selected)
      for (const t of selected.values()) {
        if (!releases.some((r) => releaseKey(h, r) === t.binding))
          rows.push({
            ...t.row,
            key: "",
            status: "held",
            reason: "Release or Issue changed since preview.",
          });
      }
    for (const n of requested)
      if (!selected && !releases.some((r) => r.issue === n))
        rows.push(held(n, "No terminal handoff released for this Issue."));
    for (const r of releases) {
      const key = releaseKey(h, r);
      const row: CleanupRow = {
        ...held(r.issue, ""),
        role: r.role,
        session: r.session,
        workspace: r.workspace,
        checkout: r.checkout,
        branch: r.branch,
        head: r.head,
      };
      let j: Journal = { done: [], pending: null };
      try {
        j = await read(h, r);
        let state = await inspect(h, r, j);
        if (selected) {
          for (const stage of stages) {
            // Read authority and observations again at each effect boundary.
            const current = await readProjects();
            const p = current.find((v) => v.repository === repository);
            requireFact(p, "Project no longer configured.");
            h = await trustedHost(p, current, api);
            requireFact(
              h.config.releases.some((v) => releaseKey(h, v) === key),
              "Release changed since preview.",
            );
            state = await inspect(h, r, j);
            requireFact(
              !state.identity || state.identity === selected.get(key)?.identity,
              "Checkout registration changed since preview.",
            );
            if (j.done.includes(stage)) continue;
            if (!observed(stage, state)) {
              j.identity ??= state.identity;
              j.pending = stage;
              await save(h, r, j);
              if (stage === "session") await archiveSession(h, r);
              if (stage === "git") {
                requireFact(state.archived, "Session archive is unconfirmed.");
                try {
                  const result = await gitPlan(
                    h,
                    r,
                    true,
                    state.treeAbsent ? "absent" : j.identity,
                  );
                  j.git = {
                    tree: state.treeAbsent ? "removed" : result.tree,
                    branch: result.branch,
                  };
                } catch (e) {
                  if (e instanceof GitHold) {
                    j.git = {
                      ...e.result,
                      tree: state.treeAbsent ? "removed" : e.result.tree,
                    };
                    await save(h, r, j);
                  }
                  throw e;
                }
                await save(h, r, j);
              }
              if (stage === "workspace") {
                requireFact(
                  state.archived && state.treeAbsent && state.branchAbsent,
                  "Checkout disposal is incomplete.",
                );
                requireFact(
                  !(await exists(r.checkout)),
                  "Checkout reappeared before archiving the workspace.",
                );
                await archiveWorkspace(h, r);
              }
              state = await facts(h, r);
              requireFact(
                observed(stage, state),
                "Operation returned without a verified result.",
              );
            }
            j.done.push(stage);
            j.pending = null;
            await save(h, r, j);
          }
        }
        row.status = j.done.length === stages.length ? "complete" : "eligible";
        if (!selected && row.status === "eligible") {
          if (j.done.length || j.pending)
            row.reason =
              "Partial cleanup. Review the recorded results and confirm the remaining operations.";
          row.key = randomUUID();
          tickets.set(row.key, {
            binding: key,
            row: { ...row },
            until: Date.now() + 600000,
            scope,
            identity: state.identity,
          });
        }
      } catch (e) {
        row.status = "held";
        row.reason = reason(e);
      }
      row.outcomes = outcomes(j, r);
      rows.push(row);
    }
    return { rows };
  } finally {
    if (selected) await rmdir(lock);
  }
}
