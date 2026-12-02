import type {
  PluginScreenParams,
  PluginScreenProps,
} from "@getpaseo/plugin/client";
import { useRpc, useHosts, useSettings } from "@getpaseo/plugin/client";
import { ExternalLink } from "@getpaseo/plugin/client/ui";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { verifyDestination } from "../shared/destination.ts";
import type { Binding, Project } from "../shared/settings.ts";
import { githubUrl, workspaceSettings } from "../shared/settings.ts";

import { issueMetadata } from "../shared/metadata.ts";
import { readAgent } from "./read-agent.ts";

function IssueRow({
  repository,
  number,
  online,
  colors,
  onPress,
}: {
  repository: string;
  number: number;
  online: boolean;
  colors: Colors;
  onPress: () => void;
}) {
  const lookup = useRpc(issueMetadata);
  const [caption, setCaption] = useState("Loading GitHub details…");
  useEffect(() => {
    let current = true;
    if (online) {
      setCaption("Loading GitHub details…");
      void lookup({ repository, number }).then(
        (result) => {
          if (current)
            setCaption(
              result
                ? `${result.state} · ${result.title}`
                : "GitHub details unavailable",
            );
        },
        () => {
          if (current) setCaption("GitHub details unavailable");
        },
      );
    }
    return () => {
      current = false;
    };
  }, [lookup, repository, number, online]);
  return (
    <Action
      colors={colors}
      onPress={onPress}
      label={`#${number} · ${online ? caption : "GitHub details unavailable"}`}
    />
  );
}

type Colors = PluginScreenProps["theme"]["colors"];
type Navigation = PluginScreenProps["navigation"];

function Action({
  label,
  onPress,
  colors,
}: {
  label: string;
  onPress: () => void;
  colors: Colors;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={{
        alignSelf: "flex-start",
        minHeight: 44,
        padding: 12,
        borderRadius: 6,
        backgroundColor: colors.accent,
      }}
    >
      <Text style={{ color: colors.accentForeground }}>{label}</Text>
    </Pressable>
  );
}

function Heading({ children, colors }: { children: string; colors: Colors }) {
  return (
    <Text
      accessibilityRole="header"
      style={{ fontSize: 20, fontWeight: "600", color: colors.foreground }}
    >
      {children}
    </Text>
  );
}

function Description({
  children,
  colors,
}: {
  children: string;
  colors: Colors;
}) {
  return <Text style={{ color: colors.foregroundMuted }}>{children}</Text>;
}

function TrackerLink({
  href,
  label,
  colors,
}: {
  href: string;
  label: string;
  colors: Colors;
}) {
  return (
    <ExternalLink href={href}>
      <Text
        style={{ color: colors.foreground, textDecorationLine: "underline" }}
      >
        {label}
      </Text>
    </ExternalLink>
  );
}

function Conversation({
  binding,
  hostId,
  online,
  label,
  navigation,
  colors,
}: {
  binding?: Binding;
  hostId: string;
  online: boolean;
  label: string;
  navigation: Navigation;
  colors: Colors;
}) {
  if (!binding)
    return (
      <Description
        colors={colors}
      >{`${label} unavailable: no binding configured.`}</Description>
    );
  if (binding.serverId !== hostId) {
    return (
      <Description
        colors={colors}
      >{`${label} unavailable: binding belongs to a different host.`}</Description>
    );
  }
  if (!online)
    return (
      <Description
        colors={colors}
      >{`${label} unavailable: host is offline.`}</Description>
    );
  if (!navigation)
    return (
      <Description
        colors={colors}
      >{`${label} navigation is unavailable in this client.`}</Description>
    );

  return (
    <VerifiedConversation
      key={JSON.stringify([binding.serverId, binding.agentId])}
      serverId={binding.serverId}
      agentId={binding.agentId}
      label={label}
      navigation={navigation}
      colors={colors}
    />
  );
}

function VerifiedConversation({
  serverId,
  agentId,
  label,
  navigation,
  colors,
}: Binding & {
  label: string;
  navigation: NonNullable<Navigation>;
  colors: Colors;
}) {
  const [status, setStatus] = useState<"checking" | "verified" | "unverified">(
    "checking",
  );
  const pending = useRef(false);
  const lifetime = useRef<AbortController>(null);

  useLayoutEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    pending.current = false;
    return () => controller.abort();
  }, [serverId, agentId]);

  const check = useCallback(
    async (open: boolean) => {
      const signal = lifetime.current?.signal;
      if (!signal || signal.aborted || pending.current) return;
      pending.current = true;
      setStatus("checking");
      const binding = { serverId, agentId };
      const verified = await verifyDestination(
        binding,
        serverId,
        true,
        readAgent,
      );
      if (signal.aborted) return;
      pending.current = false;
      if (verified !== "verified") {
        setStatus("unverified");
        return;
      }
      try {
        if (open) {
          navigation.openAgent({
            ...binding,
            focusHost: navigation.supportsFocusHost,
          });
        }
        setStatus("verified");
      } catch {
        setStatus("unverified");
      }
    },
    [agentId, navigation, serverId],
  );

  useEffect(() => {
    void check(false);
  }, [check]);

  if (status === "checking") {
    return (
      <Description
        colors={colors}
      >{`Checking ${label.toLowerCase()}…`}</Description>
    );
  }
  if (status === "unverified") {
    return (
      <View style={{ gap: 8 }}>
        <Description
          colors={colors}
        >{`${label} unavailable: Paseo could not verify the configured conversation.`}</Description>
        <Action
          label={`Check ${label.toLowerCase()} again`}
          onPress={() => void check(false)}
          colors={colors}
        />
      </View>
    );
  }
  return (
    <Action
      label={`Open ${label.toLowerCase()}`}
      onPress={() => void check(true)}
      colors={colors}
    />
  );
}

type WorkspaceProps = PluginScreenProps & {
  openConfiguration: () => void;
  openSelection: (params: PluginScreenParams) => void;
};

export function WorkspaceScreen(props: WorkspaceProps) {
  return <SelectedHostWorkspace key={props.host.id} {...props} />;
}

function SelectedHostWorkspace({
  host,
  theme,
  layout,
  params,
  navigation,
  openConfiguration,
  openSelection,
}: WorkspaceProps) {
  const settings = useSettings(workspaceSettings);
  const hosts = useHosts();
  const online = hosts.some(
    ({ serverId, status }) => serverId === host.id && status === "online",
  );
  const observed = useRef<readonly Project[]>(null);
  const ready = settings.status === "ready" ? settings.values.projects : null;
  useLayoutEffect(() => {
    if (ready || settings.status === "invalid") observed.current = ready;
  }, [ready, settings.status]);
  const projects =
    ready ??
    (!online && settings.status !== "invalid" ? observed.current : null);
  const colors = theme.colors;
  const project = projects?.find(
    ({ repository }) => repository === params.repository,
  );
  const issue = project?.issues.find(
    ({ number }) => String(number) === params.issue,
  );
  const availability = {
    hostId: host.id,
    online: online && ready !== null,
    navigation,
    colors,
  };

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.surface0 }}
      contentContainerStyle={{ padding: layout.compact ? 16 : 28 }}
    >
      <View
        style={{ width: "100%", maxWidth: 720, alignSelf: "center", gap: 16 }}
      >
        {!online && projects && (
          <Description colors={colors}>
            Host offline. Showing the last loaded GitHub links.
          </Description>
        )}
        {!projects ? (
          <>
            <Description colors={colors}>
              {settings.status === "loading"
                ? "Loading configuration…"
                : "Workspace configuration is unavailable."}
            </Description>
            {settings.status !== "loading" && (
              <Action
                label="Open configuration"
                colors={colors}
                onPress={openConfiguration}
              />
            )}
          </>
        ) : !project ? (
          <>
            <Heading colors={colors}>Projects</Heading>
            {projects.map(({ repository }) => (
              <Action
                key={repository}
                label={repository}
                colors={colors}
                onPress={() => openSelection({ repository })}
              />
            ))}
            {projects.length === 0 && (
              <Description colors={colors}>
                No GitHub projects configured.
              </Description>
            )}
            {online && (
              <Action
                label="Open configuration"
                colors={colors}
                onPress={openConfiguration}
              />
            )}
          </>
        ) : issue ? (
          <>
            <Action
              label="Back to project"
              colors={colors}
              onPress={() => openSelection({ repository: project.repository })}
            />
            <Heading
              colors={colors}
            >{`${project.repository} #${issue.number}`}</Heading>
            <TrackerLink
              href={githubUrl(project.repository, issue.number)}
              label="Open issue on GitHub"
              colors={colors}
            />
            <Conversation
              key={`${project.repository}#${issue.number}:${settings.status === "ready" ? settings.revision : ""}`}
              binding={issue.owner}
              label="Owner"
              {...availability}
            />
          </>
        ) : (
          <>
            <Action
              label="Back to projects"
              colors={colors}
              onPress={() => openSelection({})}
            />
            <Heading colors={colors}>{project.repository}</Heading>
            <TrackerLink
              href={githubUrl(project.repository)}
              label="Open repository on GitHub"
              colors={colors}
            />
            <Conversation
              key={`${project.repository}:${settings.status === "ready" ? settings.revision : ""}`}
              binding={project.mainDiscussion}
              label="Main Discussion"
              {...availability}
            />
            <Heading colors={colors}>Issues</Heading>
            {project.issues.length === 0 && (
              <Description colors={colors}>No issues configured.</Description>
            )}
            {project.issues.map(({ number }) => (
              <IssueRow
                key={githubUrl(project.repository, number)}
                number={number}
                repository={project.repository}
                online={availability.online}
                colors={colors}
                onPress={() =>
                  openSelection({
                    repository: project.repository,
                    issue: String(number),
                  })
                }
              />
            ))}
          </>
        )}
      </View>
    </ScrollView>
  );
}
