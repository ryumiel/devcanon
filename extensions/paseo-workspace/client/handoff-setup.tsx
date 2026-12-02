import type {
  PluginSurfaceProps,
  SettingsState,
} from "@getpaseo/plugin/client";
import { useRef, useState } from "react";
import { Text, TextInput, View } from "react-native";
import type { ContextRole, IssueContext } from "../shared/context.ts";
import { configuration, githubUrl, type Project } from "../shared/settings.ts";
import { Choice } from "./bind-owner.tsx";

type Props = Pick<PluginSurfaceProps, "theme" | "host"> & {
  settings: Extract<SettingsState<typeof configuration>, { status: "ready" }>;
  finish: (notice: string) => void;
};

const labels = {
  sourceUrl: "Source issue or comment URL",
  observedAt: "Observed at (ISO date and time with zone)",
  scope: "Delegated scope",
  nextActor: "Next actor and remaining work",
  label: "Evidence label",
  url: "Evidence URL",
  summary: "Evidence summary",
};

function initialDraft(
  repository: string,
  number: number,
  context?: IssueContext,
) {
  return {
    sourceUrl: context?.sourceUrl ?? githubUrl(repository, number),
    observedAt: context?.observedAt ?? new Date().toISOString(),
    scope: context?.scope ?? "",
    nextActor: context?.nextActor ?? "",
    label: context?.evidence?.label ?? "",
    url: context?.evidence?.url ?? "",
    summary: context?.evidence?.summary ?? "",
    returnTo: context?.returnTo,
  };
}

const roles: [ContextRole, string][] = [
  ["main", "Main Discussion"],
  ["owner", "Issue owner"],
  ["coordinator", "Coordinator"],
  ["focused", "Focused discussion"],
];

export function HandoffSetup({ settings, host, theme, finish }: Props) {
  const [base] = useState(() => ({
    projects: settings.values.projects,
    revision: settings.revision,
  }));
  const [selection, setSelection] = useState<{
    project: Project;
    issue: Project["issues"][number];
  }>();
  const [draft, setDraft] = useState<ReturnType<typeof initialDraft>>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const color = theme.colors.foreground;

  async function save() {
    if (!selection || !draft || pending.current) return;
    const { project, issue } = selection;
    const {
      label,
      url,
      summary,
      sourceUrl,
      observedAt,
      scope,
      nextActor,
      returnTo,
    } = draft;
    const hasEvidence = !!(label.trim() || url.trim() || summary.trim());
    if (hasEvidence && (!label.trim() || !url.trim())) {
      setError("Enter both an evidence label and its URL.");
      return;
    }
    if (
      !scope.trim() &&
      !nextActor.trim() &&
      !hasEvidence &&
      !returnTo &&
      !issue.context
    ) {
      setError("Record at least one handoff fact from the source.");
      return;
    }
    const context: IssueContext = {
      sourceUrl: sourceUrl.trim(),
      observedAt: observedAt.trim(),
    };
    if (issue.context?.focused) context.focused = issue.context.focused;
    if (issue.context?.verifier) context.verifier = issue.context.verifier;
    if (scope.trim()) context.scope = scope.trim();
    if (nextActor.trim()) context.nextActor = nextActor.trim();
    if (returnTo) context.returnTo = returnTo;
    if (hasEvidence) {
      context.evidence = { label: label.trim(), url: url.trim() };
      if (summary.trim()) context.evidence.summary = summary.trim();
    }
    const parsed = configuration.safeParse({
      projects: base.projects.map((p) =>
        p !== project
          ? p
          : {
              ...p,
              issues: p.issues.map((i) =>
                i !== issue ? i : { ...i, context },
              ),
            },
      ),
    });
    if (!parsed.success) {
      setError(parsed.error.issues[0].message);
      return;
    }
    if (Date.parse(context.observedAt) > Date.now()) {
      setError("Use the time the source was observed, up to the present.");
      return;
    }
    pending.current = true;
    setBusy(true);
    try {
      if (await settings.save(parsed.data, base.revision))
        finish("Investigation handoff saved.");
      else
        setError("Save failed. Cancel and reopen to load the latest settings.");
    } catch {
      setError(
        "Could not confirm the save. Cancel and reopen to inspect the latest settings.",
      );
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  const previous = selection?.issue.context;
  const dateChanged =
    previous &&
    (draft?.observedAt !== previous.observedAt ||
      draft?.sourceUrl !== previous.sourceUrl);
  return (
    <View style={{ gap: 8 }}>
      <Text accessibilityRole="header" style={{ fontSize: 20, color }}>
        Record an investigation handoff
      </Text>
      {!selection || !draft ? (
        <>
          <Text style={{ color }}>Choose an issue on {host.label}.</Text>
          {!base.projects.some((p) => p.issues.length) && (
            <Text style={{ color }}>Register an issue first.</Text>
          )}
          {base.projects.flatMap((project) =>
            project.issues.map((issue) => (
              <Choice
                key={project.repository + "#" + issue.number}
                color={color}
                label={project.repository + " #" + issue.number}
                press={() => {
                  setSelection({ project, issue });
                  setDraft(
                    initialDraft(
                      project.repository,
                      issue.number,
                      issue.context,
                    ),
                  );
                  setError("");
                }}
              />
            )),
          )}
        </>
      ) : (
        <>
          <Text style={{ color }}>
            {selection.project.repository} #{selection.issue.number}
          </Text>
          {(Object.keys(labels) as (keyof typeof labels)[]).map((key) => (
            <View key={key} style={{ gap: 4 }}>
              <Text style={{ color }}>{labels[key]}</Text>
              <TextInput
                accessibilityLabel={labels[key]}
                value={draft[key]}
                onChangeText={(v) => setDraft({ ...draft, [key]: v })}
                multiline={
                  key === "scope" || key === "summary" || key === "nextActor"
                }
                editable={!busy}
                autoCapitalize="none"
                autoCorrect={false}
                style={{
                  minHeight: 44,
                  padding: 8,
                  borderWidth: 1,
                  borderColor: theme.colors.foregroundMuted,
                  color,
                }}
              />
            </View>
          ))}
          <Text style={{ color }}>Return role</Text>
          {(
            [[undefined, "Unrecorded"], ...roles] as [
              ContextRole | undefined,
              string,
            ][]
          ).map(([value, name]) => (
            <Choice
              key={name}
              color={color}
              disabled={busy}
              label={(draft.returnTo === value ? "Selected · " : "") + name}
              press={() => setDraft({ ...draft, returnTo: value })}
            />
          ))}
          {dateChanged && (
            <Text style={{ color }}>
              The new source and observation time apply to the entire handoff.
              Confirm every retained fact before saving.
            </Text>
          )}
          {dateChanged && previous.focused && (
            <Text style={{ color }}>
              {[
                "Retained focused discussion",
                previous.focused.purpose,
                previous.focused.question,
                previous.focused.constraints,
                previous.focused.conclusion,
                previous.focused.returnTo &&
                  "Return role · " + previous.focused.returnTo,
                "Session · " + previous.focused.session.agentId,
              ]
                .filter(Boolean)
                .join("\n")}
            </Text>
          )}
          {dateChanged && previous.verifier && (
            <Text style={{ color }}>
              Retained verifier · {previous.verifier.agentId}
            </Text>
          )}
          <Choice
            color={color}
            disabled={busy}
            label={
              dateChanged ? "Confirm full handoff and save" : "Save handoff"
            }
            press={() => void save()}
          />
        </>
      )}
      {error && (
        <Text accessibilityRole="alert" style={{ color }}>
          {error}
        </Text>
      )}
      <Choice
        color={color}
        disabled={busy}
        label="Cancel"
        press={() => finish("")}
      />
    </View>
  );
}
