import {
  useAgent,
  useAgents,
  useHosts,
  type AgentRef,
  type PluginSurfaceProps,
  type SettingsState,
} from "@getpaseo/plugin/client";
import { useLayoutEffect, useRef, useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import {
  bindOwner,
  type configuration,
  repositorySlug,
  issueNumber,
} from "../shared/settings.ts";
import { verifyDestination } from "../shared/destination.ts";
import { readAgent } from "./read-agent.ts";

export function Choice({
  label,
  press,
  disabled,
  color,
}: {
  label: string;
  press: () => void;
  disabled?: boolean;
  color: string;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={press}
      style={{
        minHeight: 44,
        justifyContent: "center",
        paddingVertical: 8,
        opacity: disabled ? 0.5 : 1,
      }}
    >
      <Text style={{ color }}>{label}</Text>
    </Pressable>
  );
}

export function Candidate({
  agent,
  selected,
  choose,
  color,
  disabled,
}: {
  agent: AgentRef;
  selected: boolean;
  choose: () => void;
  color: string;
  disabled: boolean;
}) {
  const info = useAgent(agent);
  if (!info || info.background) return null;
  return (
    <Choice
      label={`${selected ? "Selected · " : ""}${info.title || "Untitled conversation"} · ${info.cwd} · ${agent.id}`}
      press={choose}
      color={color}
      disabled={disabled}
    />
  );
}

export function BindOwner({
  host,
  theme,
  settings,
  finish,
}: Pick<PluginSurfaceProps, "host" | "theme"> & {
  settings: Extract<SettingsState<typeof configuration>, { status: "ready" }>;
  finish: (saved: boolean) => void;
}) {
  const [base] = useState(() => ({
    projects: settings.values.projects,
    revision: settings.revision,
  }));
  const [repository, setRepository] = useState("");
  const [issue, setIssue] = useState("");
  const [owner, setOwner] = useState<AgentRef>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const online = useHosts().some(
    (h) => h.serverId === host.id && h.status === "online",
  );
  const candidates = useAgents({
    hosts: [host.id],
    where: (a) => !a.background,
  });
  const lifetime = useRef<AbortController>(null);
  const pending = useRef(false);
  useLayoutEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => controller.abort();
  }, [online, host.id]);
  const project = base.projects.find(
    (p) => p.repository === repository.trim().toLowerCase(),
  );
  const color = theme.colors.foreground;
  const field = {
    color,
    padding: 8,
    borderColor: theme.colors.foregroundMuted,
    borderWidth: 1,
  };
  const validRepository = repositorySlug.safeParse(repository.trim()).success;
  const validIssue =
    /^[1-9]\d*$/.test(issue) && issueNumber.safeParse(Number(issue)).success;
  const validTarget = validRepository && validIssue;
  const selected = candidates.find((candidate) => candidate.key === owner?.key);
  function changeIssue(value: string) {
    setIssue(value);
    setOwner(undefined);
    setError("");
  }
  function changeRepository(value: string) {
    setRepository(value);
    changeIssue("");
  }
  const conflict = base.revision !== settings.revision;
  const existing = project?.issues.find(
    (item) => item.number === Number(issue),
  )?.owner;

  async function save() {
    if (!selected || !validTarget || !online || conflict || pending.current)
      return;
    pending.current = true;
    setBusy(true);
    setError("");
    const signal = lifetime.current?.signal;
    try {
      const binding = { serverId: selected.hostId, agentId: selected.id };
      const verified = await verifyDestination(
        binding,
        host.id,
        online,
        readAgent,
      );
      if (signal?.aborted) return;
      if (verified !== "verified") {
        setError(
          "Paseo could not verify this conversation. Choose an existing owner.",
        );
        return;
      }
      if (
        await settings.save(
          bindOwner(base.projects, repository, Number(issue), binding),
          base.revision,
        )
      ) {
        if (!signal?.aborted) finish(true);
      } else {
        setError(
          "Save failed. Cancel and reopen to use the latest configuration.",
        );
      }
    } catch {
      if (!signal?.aborted) setError("Could not save this binding.");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  return (
    <View style={{ gap: 8 }}>
      <Text style={{ color }}>GitHub repository</Text>
      {base.projects.map((p) => (
        <Choice
          key={p.repository}
          color={color}
          disabled={busy}
          label={p.repository}
          press={() => changeRepository(p.repository)}
        />
      ))}
      <TextInput
        accessibilityLabel="GitHub repository"
        placeholder="owner/repository"
        autoCapitalize="none"
        autoCorrect={false}
        editable={!busy}
        style={field}
        value={repository}
        onChangeText={changeRepository}
      />
      {repository.length > 0 && !validRepository && (
        <Text style={{ color }}>Enter a GitHub owner/repository slug.</Text>
      )}
      <Text style={{ color }}>Issue number</Text>
      {project?.issues.map((item) => (
        <Choice
          key={item.number}
          label={`#${item.number}`}
          color={color}
          disabled={busy}
          press={() => changeIssue(String(item.number))}
        />
      ))}
      <TextInput
        accessibilityLabel="Issue number"
        keyboardType="number-pad"
        editable={!busy}
        style={field}
        value={issue}
        onChangeText={changeIssue}
      />
      {issue.length > 0 && !validIssue && (
        <Text style={{ color }}>Enter a positive whole issue number.</Text>
      )}
      {validTarget && (
        <>
          <Text style={{ color }}>
            Choose the accountable conversation on {host.label}.
          </Text>
          {existing && (
            <Text style={{ color }}>
              Current owner: {existing.serverId} / {existing.agentId}
            </Text>
          )}
          {online &&
            candidates.map((agent) => (
              <Candidate
                key={agent.key}
                agent={agent}
                selected={owner?.key === agent.key}
                choose={() => setOwner(agent)}
                color={color}
                disabled={busy}
              />
            ))}
          {!online || !candidates.length ? (
            <Text style={{ color }}>
              No available conversations on this host.
            </Text>
          ) : null}
        </>
      )}
      {(error || conflict) && (
        <Text accessibilityRole="alert" style={{ color }}>
          {conflict
            ? "Configuration changed. Cancel and reopen to use the latest settings."
            : error}
        </Text>
      )}
      <Choice
        label={busy ? "Saving…" : "Save owner binding"}
        press={() => void save()}
        disabled={busy || !validTarget || !selected || !online || conflict}
        color={color}
      />
      <Choice
        label="Cancel"
        press={() => finish(false)}
        disabled={busy}
        color={color}
      />
    </View>
  );
}
