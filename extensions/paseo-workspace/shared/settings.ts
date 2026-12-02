import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import { binding } from "./binding.ts";
import { contextMatchesRepository, issueContext } from "./context.ts";
export type { Binding } from "./binding.ts";
import type { Binding } from "./binding.ts";

export const repositorySlug = z
  .string()
  .regex(
    /^[a-z\d](?:[a-z\d-]{0,38})\/[a-z\d_.-]{1,100}$/i,
    "Use a GitHub owner/repository slug.",
  )
  .refine((slug) => !/\/\.{1,2}$/.test(slug), "Use a repository name.")
  .transform((slug) => slug.toLowerCase());

// A host operator selects one canonical file. RPC callers can only select a repository.
export const ledgerPath = z
  .string()
  .max(2048)
  .refine((value) => {
    const path = value.replaceAll("\\", "/");
    if (!/^(?:[A-Za-z]:)?\//.test(path) || /[\u0000-\u001f]/.test(path))
      return false;
    const parts = path.replace(/^(?:[A-Za-z]:)?\//, "").split("/");
    return (
      parts.at(-1) === "ledger.json" &&
      parts.includes(".ephemeral") &&
      parts.every((part) => part && part !== "." && part !== "..")
    );
  }, "Use the canonical absolute path to ledger.json beneath .ephemeral on the daemon.");

export const issueNumber = z.number().int().positive();
const issue = z.strictObject({
  number: issueNumber,
  owner: binding.optional(),
  context: issueContext.optional(),
});

const project = z
  .strictObject({
    repository: repositorySlug,
    mainDiscussion: binding.optional(),
    coordinator: binding.optional(),
    ledgerPath: ledgerPath.optional(),
    issues: z.array(issue).default([]),
  })
  .refine(
    ({ issues }) =>
      new Set(issues.map(({ number }) => number)).size === issues.length,
    "Issue numbers must be unique within each repository.",
  )
  .refine(
    ({ repository, issues }) =>
      issues.every(
        (issue) =>
          !issue.context ||
          contextMatchesRepository(repository, issue.number, issue.context),
      ),
    "Issue context sources must match their configured repository and issue.",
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
