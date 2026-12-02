import {
  type AgentRef,
  type PluginSurfaceProps,
  type SettingsState,
  useAgents,
  useHosts,
} from "@getpaseo/plugin/client";
import { useLayoutEffect, useRef, useState } from "react";
import { Text, TextInput, View } from "react-native";
import { Candidate, Choice } from "./bind-owner.tsx";
import { verifyDestination } from "../shared/destination.ts";
import { readAgent } from "./read-agent.ts";
import {
  githubUrl,
  type configuration,
  repositorySlug,
} from "../shared/settings.ts";
import { configureProject, type ProjectEdit } from "../shared/project-setup.ts";

type Props = Pick<PluginSurfaceProps, "host" | "theme"> & {
  settings: Extract<SettingsState<typeof configuration>, { status: "ready" }>;
  finish: (message: string) => void;
};
type Role = ProjectEdit["role"];
const roles = {
  register: "Register empty project",
  mainDiscussion: "Main Discussion",
  coordinator: "Batch coordinator",
  verifier: "Issue verifier",
  focused: "Focused discussion",
} as const;

export function ProjectSetup({ host, theme, settings, finish }: Props) {
  const [base] = useState(() => ({
    projects: settings.values.projects,
    revision: settings.revision,
  }));
  const [repository, setRepository] = useState("");
  const [role, setRole] = useState<Role>("register");
  const [number, setNumber] = useState<number>();
  const [selection, setSelection] = useState<AgentRef>();
  const [url, setUrl] = useState("");
  const [purpose, setPurpose] = useState("");
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const locked = useRef(false);
  const lifetime = useRef<AbortController>(null);
  const online = useHosts().some(
    (h) => h.serverId === host.id && h.status === "online",
  );
  useLayoutEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => controller.abort();
  }, [host.id, online]);
  const agents = useAgents({ hosts: [host.id], where: (a) => !a.background });
  const agent = agents.find((a) => a.key === selection?.key);
  const slug = repositorySlug.safeParse(repository.trim());
  const project = slug.success
    ? base.projects.find((p) => p.repository === slug.data)
    : undefined;
  const issueRole = role === "verifier" || role === "focused";
  const issue = project?.issues.find((i) => i.number === number);
  const current =
    role === "mainDiscussion"
      ? project?.mainDiscussion
      : role === "coordinator"
        ? project?.coordinator
        : role === "verifier"
          ? issue?.context?.verifier
          : role === "focused"
            ? issue?.context?.focused?.session
            : undefined;
  const conflict = base.revision !== settings.revision;
  const complete =
    slug.success &&
    (role === "register"
      ? !project
      : !!agent &&
        (!issueRole ||
          (!!issue &&
            (role !== "focused" ||
              !!issue.context?.focused ||
              (!!purpose.trim() && !!question.trim())))));
  const color = theme.colors.foreground;
  function reset() {
    setNumber(undefined);
    setSelection(undefined);
    setUrl("");
    setPurpose("");
    setQuestion("");
    setError("");
  }
  function changeRepository(value: string) {
    reset();
    setRepository(value);
    setRole(
      base.projects.some((p) => p.repository === value.trim().toLowerCase())
        ? "mainDiscussion"
        : "register",
    );
  }
  function field(label: string, value: string, change: (s: string) => void) {
    return (
      <View style={{ gap: 4 }}>
        <Text style={{ color }}>{label}</Text>
        <TextInput
          accessibilityLabel={label}
          editable={!busy}
          autoCorrect={false}
          autoCapitalize="none"
          style={{
            color,
            borderColor: theme.colors.foregroundMuted,
            borderWidth: 1,
            padding: 8,
            minHeight: 44,
          }}
          value={value}
          onChangeText={change}
        />
      </View>
    );
  }
  function choice(label: string, press: () => void, selected = false) {
    return (
      <Choice
        key={label}
        color={color}
        label={(selected ? "Selected · " : "") + label}
        press={press}
        disabled={busy}
      />
    );
  }
  async function save() {
    if (!complete || !online || conflict || locked.current) return;
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted) return;
    locked.current = true;
    setBusy(true);
    setError("");
    try {
      let edit: ProjectEdit = { role: "register" };
      if (role !== "register") {
        if (!agent) return;
        const binding = { serverId: agent.hostId, agentId: agent.id };
        const verified = await verifyDestination(
          binding,
          host.id,
          online,
          readAgent,
        );
        if (signal.aborted) return;
        if (verified !== "verified")
          throw Error("Paseo could not verify the selected conversation.");
        if (role === "mainDiscussion" || role === "coordinator")
          edit = { role, binding };
        else {
          if (!issue) return;
          const source = issue.context ?? {
            sourceUrl: url.trim(),
            observedAt: new Date().toISOString(),
          };
          edit =
            role === "verifier"
              ? { role, binding, number: issue.number, source }
              : {
                  role,
                  binding,
                  number: issue.number,
                  source,
                  purpose,
                  question,
                };
        }
      }
      const value = configureProject(base.projects, repository, edit);
      if (!(await settings.save(value, base.revision)))
        throw Error(
          "Save failed. Cancel and reopen to read the latest settings.",
        );
      if (!signal.aborted)
        finish(
          role === "register"
            ? "Project registered."
            : `${roles[role]} binding saved.`,
        );
    } catch (e) {
      if (!signal.aborted)
        setError(
          e instanceof Error && e.name !== "ZodError"
            ? e.message
            : "Check the issue source URL and handoff fields.",
        );
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }
  return (
    <View style={{ gap: 8 }}>
      <Text accessibilityRole="header" style={{ fontSize: 20, color }}>
        Projects and conversations
      </Text>
      {base.projects.map((p) =>
        choice(
          p.repository,
          () => changeRepository(p.repository),
          p === project,
        ),
      )}
      {field("GitHub repository", repository, changeRepository)}
      {slug.success && (
        <View style={{ gap: 4 }}>
          {(Object.keys(roles) as Role[])
            .filter((r) =>
              r === "register"
                ? !project
                : r === "focused" || r === "verifier"
                  ? !!project?.issues.length
                  : true,
            )
            .map((r) =>
              choice(
                roles[r],
                () => {
                  reset();
                  setRole(r);
                },
                r === role,
              ),
            )}
          {issueRole &&
            project?.issues.map((i) =>
              choice(
                `#${i.number}`,
                () => {
                  reset();
                  setNumber(i.number);
                  setUrl(
                    i.context?.sourceUrl ??
                      githubUrl(project.repository, i.number),
                  );
                },
                number === i.number,
              ),
            )}
        </View>
      )}
      {issueRole && issue && (
        <View style={{ gap: 6 }}>
          {issue.context ? (
            <Text selectable style={{ color }}>
              Use the handoff recorded {issue.context.observedAt} at{" "}
              {issue.context.sourceUrl}.
            </Text>
          ) : (
            <>
              {field("Handoff issue or comment URL", url, setUrl)}
              <Text style={{ color }}>
                Confirm the handoff in this source before saving. Saving records
                your observation time.
              </Text>
            </>
          )}
          {role === "focused" &&
            (issue.context?.focused ? (
              <Text style={{ color }}>
                Purpose · {issue.context.focused.purpose}
                {"\n"}Question · {issue.context.focused.question}
              </Text>
            ) : (
              <>
                {field("Discussion purpose", purpose, setPurpose)}
                {field("Originating question", question, setQuestion)}
              </>
            ))}
        </View>
      )}
      {slug.success && role !== "register" && (!issueRole || issue) && (
        <>
          <Text style={{ color }}>
            Choose the existing {roles[role].toLowerCase()} conversation on{" "}
            {host.label}.
          </Text>
          {current && (
            <Text selectable style={{ color }}>
              Current binding · {current.serverId} / {current.agentId}
            </Text>
          )}
          {online &&
            agents.map((a) => (
              <Candidate
                key={a.key}
                agent={a}
                selected={selection?.key === a.key}
                choose={() => setSelection(a)}
                color={color}
                disabled={busy}
              />
            ))}
          {!agents.length && (
            <Text style={{ color }}>
              No available conversations on this host.
            </Text>
          )}
        </>
      )}
      {(!online || error || conflict) && (
        <Text accessibilityRole="alert" style={{ color }}>
          {!online
            ? "The selected host is offline."
            : conflict
              ? "Configuration changed. Cancel and reopen to read the latest settings."
              : error}
        </Text>
      )}
      <Choice
        color={color}
        label={
          busy
            ? "Saving…"
            : role === "register"
              ? "Register project"
              : "Save conversation binding"
        }
        press={() => void save()}
        disabled={busy || !complete || !online || conflict}
      />
      <Choice
        color={color}
        label="Cancel"
        press={() => finish("")}
        disabled={busy}
      />
    </View>
  );
}
