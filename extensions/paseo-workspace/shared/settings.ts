import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const repositorySlug = z
  .string()
  .regex(
    /^[a-z\d](?:[a-z\d-]{0,38})\/[a-z\d_.-]{1,100}$/i,
    "Use a GitHub owner/repository slug.",
  )
  .refine((slug) => !/\/\.{1,2}$/.test(slug), "Use a repository name.")
  .transform((slug) => slug.toLowerCase());

const identifier = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[\w.-]+$/, "Use the exact Paseo ID.");
const binding = z.strictObject({ serverId: identifier, agentId: identifier });
export type Binding = z.infer<typeof binding>;

export const issueNumber = z.number().int().positive();
const issue = z.strictObject({
  number: issueNumber,
  owner: binding.optional(),
});

const project = z
  .strictObject({
    repository: repositorySlug,
    mainDiscussion: binding.optional(),
    issues: z.array(issue).default([]),
  })
  .refine(
    ({ issues }) =>
      new Set(issues.map(({ number }) => number)).size === issues.length,
    "Issue numbers must be unique within each repository.",
  );

export const configuration = z
  .strictObject({
    projects: z.array(project).default([]),
  })
  .refine(
    ({ projects }) =>
      new Set(projects.map(({ repository }) => repository)).size ===
      projects.length,
    "Configure each GitHub repository only once.",
  );

export const workspaceSettings = defineSettings({
  id: "workspace",
  scope: "host",
  version: 1,
  schema: configuration,
});

export type Project = z.infer<typeof project>;

export function githubUrl(repository: string, number?: number): string {
  const slug = repositorySlug.parse(repository);
  const base = `https://github.com/${slug}`;
  return number === undefined
    ? base
    : `${base}/issues/${issueNumber.parse(number)}`;
}

/** Change only the issue explicitly selected by the operator. */
export function bindOwner(
  projects: Project[],
  repository: string,
  number: number,
  owner: Binding,
) {
  const slug = repositorySlug.parse(repository.trim());
  const target = projects.find((project) => project.repository === slug);
  const issues = target?.issues ?? [];
  const updated = {
    ...target,
    repository: slug,
    issues: issues.some((issue) => issue.number === number)
      ? issues.map((issue) =>
          issue.number === number ? { ...issue, owner } : issue,
        )
      : [...issues, { number, owner }],
  };
  return configuration.parse({
    projects: target
      ? projects.map((project) => (project === target ? updated : project))
      : [...projects, updated],
  });
}
