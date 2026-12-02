import { z } from "zod";
import { binding, type Binding } from "./binding.ts";
import type { Project } from "./settings.ts";

const role = z.enum(["main", "coordinator", "owner", "focused"]);
const timestamp = z.iso.datetime({ offset: true });
const note = z.string().trim().min(1).max(2000);
const link = z.string().max(2048);
export type ContextRole = z.infer<typeof role>;

// These are operator-recorded observations. Keep their provenance and original
// timestamp when rereading settings or displaying a cached copy offline.
export const issueContext = z.strictObject({
  sourceUrl: link,
  observedAt: timestamp,
  scope: note.optional(),
  verifier: binding.optional(),
  nextActor: note.optional(),
  returnTo: role.optional(),
  evidence: z
    .strictObject({ label: note, url: link, summary: note.optional() })
    .optional(),
  focused: z
    .strictObject({
      session: binding,
      purpose: note,
      question: note,
      constraints: note.optional(),
      conclusion: note.optional(),
      returnTo: role.exclude(["focused"]).optional(),
    })
    .optional(),
});

export type IssueContext = z.infer<typeof issueContext>;

// Parse links as the browser will open them. Reject credentials, redirects in
// query parameters and path normalization (including encoded dot segments).
function repoPath(source: string, repository: string): string | undefined {
  try {
    const url = new URL(source);
    if (
      url.origin !== "https://github.com" ||
      url.username ||
      url.password ||
      url.search ||
      url.href !== source ||
      /%2f|%5c/i.test(url.pathname)
    )
      return;
    const [, owner, repo, ...path] = url.pathname.split("/");
    if (`${owner}/${repo}`.toLowerCase() !== repository.toLowerCase()) return;
    return path.join("/") + url.hash;
  } catch {
    return;
  }
}

export function contextMatchesRepository(
  repository: string,
  number: number,
  context: IssueContext,
): boolean {
  const source = repoPath(context.sourceUrl, repository);
  if (source === undefined) return false;
  const sourceIssue = /^issues\/([1-9]\d*)(?:#issuecomment-[1-9]\d*)?$/.exec(
    source,
  );
  if (sourceIssue?.[1] !== String(number)) return false;
  if (!context.evidence) return true;
  const evidence = repoPath(context.evidence.url, repository);
  return (
    evidence !== undefined &&
    /^(?:(?:pull|issues)\/[1-9]\d*(?:#issuecomment-[1-9]\d*)?|commit\/[\da-f]{7,64}|blob\/[\w.%-]+\/[\w./%-]+(?:#L[1-9]\d*(?:-L[1-9]\d*)?)?)$/i.test(
      evidence,
    )
  );
}

type Issue = Project["issues"][number];
export function contextDestination(
  project: Project,
  issue: Issue,
  role: ContextRole,
): Binding | undefined {
  switch (role) {
    case "main":
      return project.mainDiscussion;
    case "coordinator":
      return project.coordinator;
    case "owner":
      return issue.owner;
    case "focused":
      return issue.context?.focused?.session;
  }
}
