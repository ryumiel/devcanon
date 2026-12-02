import {
  configuration,
  repositorySlug,
  type Binding,
  type Project,
} from "./settings.ts";

type HandoffSource = { sourceUrl: string; observedAt: string };
export type ProjectEdit =
  | { role: "register" }
  | { role: "mainDiscussion" | "coordinator"; binding: Binding }
  | {
      role: "verifier";
      number: number;
      source: HandoffSource;
      binding: Binding;
    }
  | {
      role: "focused";
      number: number;
      source: HandoffSource;
      binding: Binding;
      purpose: string;
      question: string;
    };

export function configureProject(
  projects: Project[],
  repository: string,
  edit: ProjectEdit,
) {
  const slug = repositorySlug.parse(repository.trim());
  const existing = projects.find((p) => p.repository === slug);
  const project = existing ?? { repository: slug, issues: [] };
  let updated = project;
  if (edit.role === "register") {
    if (existing) throw Error("This project is already registered.");
  } else if ("number" in edit) {
    const target = project.issues.find((i) => i.number === edit.number);
    if (!target) throw Error("Select a registered issue.");
    const context = target.context ?? edit.source;
    const original = target.context?.focused;
    // A rebind changes only the destination. The handoff text and its original
    // observation still belong to the operator's cited issue or comment.
    const revised =
      edit.role === "verifier"
        ? { ...context, verifier: edit.binding }
        : {
            ...context,
            focused: original
              ? { ...original, session: edit.binding }
              : {
                  session: edit.binding,
                  purpose: edit.purpose,
                  question: edit.question,
                },
          };
    updated = {
      ...project,
      issues: project.issues.map((i) =>
        i === target ? { ...i, context: revised } : i,
      ),
    };
  } else {
    updated = { ...project, [edit.role]: edit.binding };
  }
  return configuration.parse({
    projects: existing
      ? projects.map((p) => (p === existing ? updated : p))
      : [...projects, updated],
  });
}
