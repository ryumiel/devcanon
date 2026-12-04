import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, dirname, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import {
  issueNumber,
  repositorySlug,
  type Project,
} from "../shared/settings.ts";
import { resolvedOwner } from "../shared/coordinator-request.ts";
import type { LedgerItem } from "../shared/ledger.ts";
import { readProjectLedger } from "./read-ledger.ts";

const exec = promisify(execFile);
const id = z.string().regex(/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/);
const path = z
  .string()
  .refine((p) => isAbsolute(p) && resolve(p) === p && !/[\r\n\0]/.test(p));
const releaseSchema = z.strictObject({
  issue: issueNumber,
  role: z.enum(["owner", "verifier"]),
  session: id,
  workspace: id,
  checkout: path,
  branch: z.string().min(1).nullable(),
  head: z.string().regex(/^[a-f0-9]{40}$/),
  pr: issueNumber.nullable(),
  accepted: z.literal(true),
});
export type Release = z.infer<typeof releaseSchema>;
const configSchema = z.strictObject({
  repository: repositorySlug,
  root: path,
  ledger: path,
  home: path,
  paseo: path,
  helper: path,
  releases: z.array(releaseSchema).max(1000),
});
export type Host = {
  directory: string;
  serverId: string;
  config: z.infer<typeof configSchema>;
  project: Project;
  projects: Project[];
  api: PluginHandlerContext["paseo"];
};
export function requireFact(value: unknown, reason: string): asserts value {
  if (!value) throw Error(reason);
}
export async function exists(file: string) {
  try {
    await lstat(file);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw e;
  }
}
export async function trustedHost(
  project: Project,
  projects: Project[],
  api: Host["api"],
): Promise<Host> {
  const { self } = await api.hosts.list();
  const serverId = id.parse(self.serverId);
  const directory = join(
    homedir(),
    ".config/devcanon/paseo-cleanup",
    serverId,
    repositorySlug.parse(project.repository),
  );
  const file = join(directory, "host.json");
  requireFact(
    await exists(file),
    "Direct cleanup is not enabled for this host and repository.",
  );
  for (const p of [directory, file]) {
    const st = await lstat(p);
    requireFact(
      p === file ? st.isFile() && st.size < 1048576 : st.isDirectory(),
      "Invalid cleanup authority.",
    );
    requireFact(
      (await realpath(p)) === p &&
        st.uid === process.getuid?.() &&
        (st.mode & 0o077) === 0,
      "Cleanup authority must be private and owned by the daemon user.",
    );
  }
  const config = configSchema.parse(JSON.parse(await readFile(file, "utf8")));
  requireFact(
    config.repository === project.repository &&
      config.ledger === project.ledgerPath,
    "Configured ledger does not match the host authority.",
  );
  return { directory, serverId, config, project, projects, api };
}
export const releaseKey = (h: Host, r: Release) =>
  createHash("sha256")
    .update(
      JSON.stringify([
        h.serverId,
        h.config.repository,
        h.config.root,
        h.config.ledger,
        h.config.home,
        h.config.helper,
        h.config.paseo,
        r,
      ]),
    )
    .digest("hex");
async function command(file: string, args: string[], cwd: string) {
  const result = await exec(file, args, {
    cwd,
    timeout: 25000,
    maxBuffer: 4 * 1024 * 1024,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GH_PROMPT_DISABLED: "1" },
  });
  return result.stdout.trim();
}
async function cli(h: Host, ...args: string[]) {
  return JSON.parse(
    await command(
      h.config.paseo,
      ["--home", h.config.home, ...args, "--json"],
      h.directory,
    ),
  );
}
export async function gitPlan(
  h: Host,
  r: Release,
  execute = false,
  registration?: string | null,
) {
  const args = [
    h.config.helper,
    "--repo",
    h.config.root,
    "--worktree",
    r.checkout,
    ...(r.branch === null ? ["--detached"] : ["--branch", r.branch]),
    ...(registration ? ["--expected-registration", registration] : []),
    "--expected-head",
    r.head,
    execute ? "--execute" : "--dry-run",
  ];
  const raw = await command("/bin/bash", args, h.directory).catch(
    (e: unknown) => {
      if (
        e &&
        typeof e === "object" &&
        "stdout" in e &&
        typeof e.stdout === "string" &&
        e.stdout.includes("SCOPE=targeted")
      )
        return e.stdout;
      throw e;
    },
  );
  const fields = Object.fromEntries(
    raw.split("\n").map((line) => {
      const n = line.indexOf("=");
      return [line.slice(0, n), line.slice(n + 1)];
    }),
  );
  requireFact(
    fields.SCOPE === "targeted" &&
      fields.MODE === (execute ? "execute" : "dry-run") &&
      fields.EXPECTED_HEAD === r.head &&
      fields.WORKTREE === r.checkout &&
      fields.BRANCH === (r.branch ?? ""),
    "Unrecognized cleanup helper response.",
  );
  const result = { tree: fields.WORKTREE_STATUS, branch: fields.BRANCH_STATUS };
  if (fields.STATUS !== "ok") {
    const failedTree = ["retained", "failed"].includes(result.tree);
    throw new GitHold(
      failedTree ? fields.WORKTREE_REASON : fields.BRANCH_REASON,
      result,
    );
  }
  return result;
}
export class GitHold extends Error {
  readonly result: { tree: string; branch: string };
  constructor(message: string, result: { tree: string; branch: string }) {
    super(message);
    this.result = result;
  }
}
export type Facts = {
  identity: string | null;
  archived: boolean;
  treeAbsent: boolean;
  branchAbsent: boolean;
  workspaceAbsent: boolean;
};
const sameOrInside = (p: string, root: string) =>
  p === root || p.startsWith(root + sep);
function localPath(p: string) {
  return p.startsWith("~/") ? join(homedir(), p.slice(2)) : p;
}
// Ambiguous or local host labels can protect an assignment. Disposal authority
// itself always requires the exact server ID from the private release.
function mayBeLocal(host: string | undefined, serverId: string) {
  return !host || host === "local" || host === serverId;
}
export function hasOtherAssignment(
  items: LedgerItem[],
  release: Release,
  sameRepository: boolean,
  serverId: string,
) {
  return items.some(
    (item) =>
      (item.decision?.session.agentId === release.session &&
        mayBeLocal(item.decision.session.serverId, serverId)) ||
      ((!sameRepository ||
        item.number !== release.issue ||
        release.role !== "owner") &&
        item.ownerThreadId === release.session &&
        mayBeLocal(item.ownerHostId, serverId)),
  );
}
export async function facts(h: Host, r: Release): Promise<Facts> {
  const c = h.config;
  const match = c.releases.filter(
    (x) =>
      x.session === r.session ||
      x.workspace === r.workspace ||
      x.checkout === r.checkout ||
      (r.branch !== null && x.branch === r.branch),
  );
  requireFact(match.length === 1, "Conflicting or shared released resources.");
  requireFact(
    ![c.root, c.ledger, h.directory, c.home, process.cwd()].some((p) =>
      sameOrInside(p, r.checkout),
    ),
    "Protected checkout.",
  );
  requireFact(
    (await realpath(c.root)) === c.root &&
      (await realpath(dirname(r.checkout))) === dirname(r.checkout),
    "Checkout path identity changed.",
  );
  const ledger = await readProjectLedger(h.project, "cleanup");
  const item = ledger.items.find((i) => i.number === r.issue);
  const issue = h.project.issues.find((i) => i.number === r.issue);
  requireFact(
    issue &&
      ledger.status === "ready" &&
      item?.state === "CLOSED" &&
      !item.wait &&
      !item.decision,
    "Issue is missing, active or waiting in the ledger.",
  );
  requireFact(
    !item.next && !item.detail && !item.actor,
    "Ledger records outstanding work or a next actor.",
  );
  requireFact(
    !item.evidence.some((e) =>
      [
        "Ledger PR records are invalid or disagree",
        "Ledger head records disagree",
        "Ledger merge records disagree",
      ].includes(e.label),
    ),
    "Conflicting ledger delivery evidence.",
  );
  if (r.role === "owner") {
    const ownerHead = item.evidence.find(
      (e) => e.url && e.label.startsWith("Recorded head "),
    );
    requireFact(
      !ownerHead ||
        ownerHead.url === `https://github.com/${c.repository}/commit/${r.head}`,
      "Owner delivery head changed since release.",
    );
  }
  const ledgerPr = item.evidence.find((e) =>
    e.label.startsWith("Pull request #"),
  );
  requireFact(
    !ledgerPr ||
      ledgerPr.url === `https://github.com/${c.repository}/pull/${r.pr}`,
    "Linked PR differs from the released handoff.",
  );
  const binding =
    r.role === "owner"
      ? resolvedOwner(issue.owner, item)
      : issue.context?.verifier;
  requireFact(
    binding?.serverId === h.serverId && binding.agentId === r.session,
    "Current handoff does not match the released session.",
  );
  for (const project of h.projects) {
    if (project.ledgerPath) {
      const source =
        project.repository === c.repository
          ? ledger
          : await readProjectLedger(project, "cleanup");
      requireFact(
        source.status === "ready",
        "Cannot verify other ledger assignments.",
      );
      requireFact(
        source.controller &&
          !(
            mayBeLocal(source.controller.host, h.serverId) &&
            source.controller.thread_id === r.session
          ),
        "Session controls a configured coordination ledger.",
      );
      requireFact(
        !hasOtherAssignment(
          source.items,
          r,
          project.repository === c.repository,
          h.serverId,
        ),
        "Session is assigned to another Issue or role.",
      );
    }
    const refs = [
      project.coordinator,
      project.mainDiscussion,
      ...project.issues.flatMap((i) => [
        i.context?.focused?.session,
        ...(project.repository === c.repository &&
        i.number === r.issue &&
        r.role === "owner"
          ? []
          : [i.owner]),
        ...(project.repository === c.repository &&
        i.number === r.issue &&
        r.role === "verifier"
          ? []
          : [i.context?.verifier]),
      ]),
    ];
    requireFact(
      !refs.some(
        (b) => b?.agentId === r.session && mayBeLocal(b.serverId, h.serverId),
      ),
      "Session has another project role.",
    );
  }
  const provider = async (kind: string, n: number) =>
    JSON.parse(
      await command(
        "gh",
        ["api", "repos/" + c.repository + "/" + kind + "/" + n],
        h.directory,
      ),
    );
  const tracker = await provider("issues", r.issue);
  requireFact(
    tracker.html_url?.toLowerCase() ===
      `https://github.com/${c.repository}/issues/${r.issue}` &&
      !tracker.pull_request &&
      tracker.state === "closed",
    "GitHub Issue closure could not be verified.",
  );
  if (r.pr !== null) {
    const pr = await provider("pulls", r.pr);
    requireFact(
      pr.html_url?.toLowerCase() ===
        `https://github.com/${c.repository}/pull/${r.pr}` && pr.merged === true,
      "Linked PR is not verified merged.",
    );
    const retainedMerge = item.evidence.find(
      (e) => e.url && e.label.startsWith("Merge commit "),
    );
    requireFact(
      !retainedMerge ||
        retainedMerge.url?.toLowerCase() ===
          `https://github.com/${c.repository}/commit/${pr.merge_commit_sha}`,
      "Merge evidence differs from the merged PR.",
    );
    if (r.role === "owner")
      requireFact(
        [pr.head?.sha, pr.merge_commit_sha].includes(r.head),
        "Owner delivery commit differs from the merged PR.",
      );
  }
  const origin = await command(
    "git",
    ["-C", c.root, "remote", "get-url", "origin"],
    h.directory,
  );
  requireFact(
    [
      `https://github.com/${c.repository}`,
      `git@github.com:${c.repository}`,
    ].includes(origin.replace(/\.git$/, "").toLowerCase()),
    "Repository origin differs from the release.",
  );
  const status = await cli(h, "daemon", "status");
  requireFact(
    status.serverId === h.serverId && status.home === c.home,
    "Paseo home does not identify this host.",
  );
  const [agents, workspaces, terminals, schedules, handle] = await Promise.all([
    cli(h, "ls", "--all", "--global"),
    cli(h, "workspace", "ls"),
    cli(h, "terminal", "ls", "--all"),
    cli(h, "schedule", "ls", "--all"),
    h.api.agents.ref(r.session).refresh(),
  ]);
  requireFact(
    [agents, workspaces, terminals, schedules].every(Array.isArray),
    "Host inventory unavailable.",
  );
  const agent = agents.find((a: { id: string }) => a.id === r.session);
  requireFact(
    agent?.workspaceId === r.workspace && localPath(agent.cwd) === r.checkout,
    "Released agent identity or checkout changed.",
  );
  const observed = await cli(h, "inspect", r.session);
  requireFact(
    observed.Id === r.session && typeof observed.Archived === "boolean",
    "Session archival is unconfirmed.",
  );
  const archived = observed.Archived === true;
  if (!archived) {
    requireFact(
      handle?.agent.id === r.session &&
        !handle.agent.archivedAt &&
        (handle.agent.status === "idle" ||
          (String(handle.agent.status) === "closed" &&
            observed.Status === "closed")) &&
        !handle.agent.activeTurn &&
        handle.agent.pendingPermissions?.length === 0,
      "Session is active, waiting or unavailable.",
    );
    requireFact(
      (await h.api.agents.ref(r.session).backgroundWork.list()).length === 0,
      "Session has background work.",
    );
  }
  requireFact(
    !agents.some(
      (a: { id: string; workspaceId: string; cwd: string; status: string }) =>
        a.id !== r.session &&
        (a.workspaceId === r.workspace ||
          sameOrInside(localPath(a.cwd), r.checkout)),
    ),
    "Another session uses this workspace or checkout.",
  );
  const ws = workspaces.find(
    (w: { workspaceId: string }) => w.workspaceId === r.workspace,
  );
  requireFact(
    !ws || ws.cwd === r.checkout,
    "Workspace points to a different checkout.",
  );
  requireFact(
    !workspaces.some(
      (w: { workspaceId: string; cwd: string }) =>
        w.workspaceId !== r.workspace && sameOrInside(w.cwd, r.checkout),
    ),
    "Shared workspace path.",
  );
  requireFact(
    !terminals.some(
      (t: { workspaceId?: string; cwd?: string }) =>
        !t.workspaceId ||
        t.workspaceId === r.workspace ||
        !t.cwd ||
        sameOrInside(localPath(t.cwd), r.checkout),
    ),
    "Active or unidentified terminal.",
  );
  requireFact(
    schedules.length === 0,
    "Scheduled work requires coordinator review.",
  );
  const treeExists = await exists(r.checkout);
  let identity = null;
  if (treeExists) {
    requireFact(
      (await realpath(r.checkout)) === r.checkout,
      "Checkout is a symbolic link.",
    );
    const st = await lstat(r.checkout, { bigint: true });
    const gitDir = await command(
      "git",
      ["-C", r.checkout, "rev-parse", "--absolute-git-dir"],
      h.directory,
    );
    const gd = await lstat(gitDir, { bigint: true });
    identity = [st.dev, st.ino, gd.dev, gd.ino].join(":");
    const dirty = await command(
      "git",
      [
        "-C",
        r.checkout,
        "status",
        "--porcelain=v1",
        "--ignored",
        "--untracked-files=all",
      ],
      h.directory,
    );
    requireFact(!dirty, "Checkout contains local changes or untracked files.");
  }
  const git = await gitPlan(h, r, false, identity);
  requireFact(
    ["eligible", "already-absent"].includes(git.tree) &&
      (r.branch === null
        ? git.branch === "skipped"
        : ["eligible", "already-absent"].includes(git.branch)),
    "Worktree or local branch is protected.",
  );
  requireFact(
    treeExists === (git.tree === "eligible"),
    "Worktree path and registration disagree.",
  );
  return {
    identity,
    archived,
    treeAbsent: !treeExists,
    branchAbsent: r.branch === null || git.branch === "already-absent",
    workspaceAbsent: !ws,
  };
}
export const archiveSession = (h: Host, r: Release) =>
  h.api.agents.ref(r.session).archive();
export const archiveWorkspace = (h: Host, r: Release) =>
  h.api.workspaces.ref(r.workspace).archive();
