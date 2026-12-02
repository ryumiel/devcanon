import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import {
  githubUrl,
  issueNumber,
  repositorySlug,
  type Project,
} from "./settings.ts";

const details = z.object({
  title: z.string().trim().min(1),
  state: z.enum(["open", "closed"]),
});
export const issueMetadata = defineRpc({
  name: "issue.metadata",
  input: z.object({ repository: repositorySlug, number: issueNumber }),
  output: details.nullable(),
});

export async function readMetadata(
  projects: Project[],
  repository: string,
  number: number,
  request = fetch,
) {
  if (
    !projects
      .find((project) => project.repository === repository)
      ?.issues.some((issue) => issue.number === number)
  )
    return null;
  const api = `https://api.github.com/repos/${repository}/issues/${number}`;
  try {
    const response = await request(api, {
      redirect: "error",
      signal: AbortSignal.timeout(8000),
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "DevCanon-workspace",
      },
    });
    if (!response.ok) return null;
    const issue = await response.json();
    if (
      !issue ||
      "pull_request" in issue ||
      issue.number !== number ||
      issue.url?.toLowerCase() !== api ||
      issue.html_url?.toLowerCase() !== githubUrl(repository, number)
    )
      return null;
    const result = details.safeParse(issue);
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}
