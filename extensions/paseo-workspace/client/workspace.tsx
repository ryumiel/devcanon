import type {
  PluginScreenParams,
  PluginScreenProps,
} from "@getpaseo/plugin/client";
import { useHosts, useSettings } from "@getpaseo/plugin/client";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import {
  githubUrl,
  workspaceSettings,
  type Project,
} from "../shared/settings.ts";
import { CoordinatorRequest } from "./coordinator-request.tsx";
import { Attention } from "./attention.tsx";
import { IssueDetail, IssueRow } from "./issue-detail.tsx";
import {
  Action,
  Copy,
  dateLabel,
  paper,
  Panel,
  SourceLink,
  Title,
} from "./overview-ui.tsx";
import { Conversation, Routes, type Detail } from "./project-actions.tsx";
import { Data, useProjectSource } from "./project-source.ts";

import { rememberSessionReturn } from "./session-return.ts";
import { rememberOpener, useRouteFocus } from "./route-focus.ts";

type WorkspaceProps = PluginScreenProps & {
  openConfiguration: () => void;
  openSelection: (params: PluginScreenParams) => void;
};

export function WorkspaceScreen(props: WorkspaceProps) {
  return <HostWorkspace key={props.host.id} {...props} />;
}
function HostWorkspace(props: WorkspaceProps) {
  const { host, layout, params, openConfiguration, openSelection } = props;
  const settings = useSettings(workspaceSettings);
  const online = useHosts().some(
    (h) => h.serverId === host.id && h.status === "online",
  );
  const observed = useRef<{ projects: Project[]; revision: string } | null>(
    null,
  );
  const ready = settings.status === "ready" ? settings : null;
  useLayoutEffect(() => {
    if (ready)
      observed.current = {
        projects: ready.values.projects,
        revision: String(ready.revision),
      };
    if (settings.status === "invalid") observed.current = null;
  }, [ready, settings.status]);
  const projects =
    ready?.values.projects ??
    (!online && settings.status !== "invalid"
      ? observed.current?.projects
      : null);
  const revision = ready
    ? String(ready.revision)
    : (observed.current?.revision ?? "");
  const project =
    projects?.find((p) => p.repository === params.repository) ??
    (!params.repository && !params.projects && projects?.length === 1
      ? projects[0]
      : undefined);
  const [width, setWidth] = useState(layout.compact ? 390 : 900);
  const compact = width <= 740;
  const listKey = JSON.stringify([host.id, "projects"]);
  const listRoot = useRef<View>(null);
  useRouteFocus(listKey, !!projects && !project, listRoot);
  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: paper }}
      onLayout={(e) => {
        const w = e.nativeEvent.layout.width;
        if (w > 0) setWidth(w);
      }}
    >
      <View
        style={{
          backgroundColor: "#193632",
          paddingVertical: 12,
          paddingHorizontal: compact ? 16 : 28,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 9 }}>
          <Text
            style={{
              color: "#193632",
              backgroundColor: "#c4e8ac",
              borderRadius: 6,
              paddingHorizontal: 8,
              paddingVertical: 3,
              fontWeight: "800",
              fontSize: 18,
            }}
          >
            D
          </Text>
          <Text style={{ fontWeight: "700", fontSize: 18, color: "#ffffff" }}>
            DevCanon
          </Text>
        </View>
        <Text
          numberOfLines={1}
          style={{ color: "#d1ded8", fontSize: 12, flexShrink: 1 }}
        >
          {host.label}
        </Text>
      </View>
      <View
        ref={listRoot}
        style={{
          width: "100%",
          maxWidth: 1120,
          alignSelf: "center",
          padding: compact ? 16 : 28,
          paddingBottom: 48,
          gap: 14,
        }}
      >
        {!online && projects && (
          <Copy small>Host offline. Showing last observed sources.</Copy>
        )}
        {!projects ? (
          <Panel>
            <Title hero compact={compact}>
              Workspace
            </Title>
            <Copy>
              {settings.status === "loading"
                ? "Loading configuration…"
                : "Workspace configuration is unavailable."}
            </Copy>
            {settings.status !== "loading" && (
              <Action label="Open configuration" onPress={openConfiguration} />
            )}
          </Panel>
        ) : project ? (
          <ProjectWorkspace
            key={JSON.stringify([
              project.repository,
              revision,
              params.returnVisit,
            ])}
            {...props}
            project={project}
            projects={projects}
            online={online && !!ready}
            revision={revision}
            compact={compact}
          />
        ) : (
          <>
            <Title hero compact={compact}>
              Projects
            </Title>
            <Panel>
              {projects.length === 0 && (
                <Copy>No GitHub projects configured.</Copy>
              )}
              {projects.map((p) => (
                <Action
                  key={p.repository}
                  id={"project-" + p.repository}
                  label={p.repository}
                  arrow
                  onPress={() => {
                    rememberOpener(listKey, "project-" + p.repository);
                    openSelection({ repository: p.repository });
                  }}
                />
              ))}
            </Panel>
            {online && (
              <Action
                primary
                label="Open configuration"
                onPress={openConfiguration}
              />
            )}
          </>
        )}
      </View>
    </ScrollView>
  );
}

function ProjectWorkspace({
  project,
  projects,
  online,
  revision,
  host,
  params,
  compact,
  openSelection,
  openConfiguration,
  navigation,
}: WorkspaceProps & {
  project: Project;
  projects: Project[];
  online: boolean;
  revision: string;
  compact: boolean;
}) {
  const [refresh, setRefresh] = useState(0);
  const data = useProjectSource(
    project,
    host,
    online,
    revision,
    refresh,
    projects,
  );
  const issue = project.issues.find((i) => String(i.number) === params.issue);
  const detail: Detail =
    params.detail === "focused" || params.detail === "evidence"
      ? params.detail
      : "issue";
  const routeKey = JSON.stringify([
    host.id,
    project.repository,
    issue?.number,
    issue ? detail : "project",
  ]);
  const repo = project.repository;
  const back = useCallback(() => {
    const previous = params.from;
    if (!issue) openSelection({ projects: "all" });
    else if (
      detail !== "issue" &&
      (previous === "issue" || previous === "focused")
    ) {
      const dest: PluginScreenParams = {
        repository: repo,
        issue: String(issue.number),
      };
      if (previous === "focused") {
        dest.detail = "focused";
        dest.from = params.focusFrom === "project" ? "project" : "issue";
      }
      openSelection(dest);
    } else openSelection({ repository: repo });
  }, [detail, issue, openSelection, params.from, params.focusFrom, repo]);
  // Screen callbacks may be recreated by the host as it observes changes.
  const backRef = useRef(back);
  backRef.current = back;
  const stableBack = useCallback(() => backRef.current(), []);
  const contentRoot = useRef<View>(null);
  useRouteFocus(routeKey, true, contentRoot, stableBack, params.returnFocus);
  const remember = (id: string) => rememberOpener(routeKey, id);
  const visit = (number: number, target: Detail, opener: string) => {
    remember(opener);
    const dest: PluginScreenParams = {
      repository: repo,
      issue: String(number),
    };
    if (target !== "issue") {
      dest.detail = target;
      dest.from = issue ? detail : "project";
      if (detail === "focused" && params.from) dest.focusFrom = params.from;
    }
    openSelection(dest);
  };
  const reload = () => setRefresh((n) => n + 1);
  return (
    <Data.Provider value={data}>
      <Routes.Provider
        value={{
          navigation,
          visit,
          remember: (opener) => {
            remember(opener);
            rememberSessionReturn(
              host.id,
              { ...params, repository: repo },
              opener,
            );
          },
          reload,
        }}
      >
        <View ref={contentRoot} style={{ gap: 14 }}>
          <View
            style={{
              flexDirection: compact || issue ? "column" : "row",
              alignItems: compact || issue ? "stretch" : "center",
              justifyContent: "space-between",
              gap: 4,
            }}
          >
            {!issue && (
              <View style={{ gap: 4, marginBottom: 8 }}>
                <Copy small strong>
                  {repo}
                </Copy>
                <Title hero compact={compact}>
                  {repo.split("/")[1]}
                </Title>
              </View>
            )}
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                flexWrap: "wrap",
              }}
            >
              <Action
                label={
                  issue
                    ? detail !== "issue" && params.from === "focused"
                      ? "Back to focused discussion"
                      : detail !== "issue" && params.from === "issue"
                        ? "Back to issue"
                        : "Back to project"
                    : "All projects"
                }
                onPress={back}
              />
              <Action label="Refresh sources" onPress={reload} />
            </View>
          </View>
          {!issue && <CoordinatorRequest />}
          {issue ? (
            <IssueDetail detail={detail} issue={issue} compact={compact} />
          ) : (
            <>
              <View
                style={{
                  flexDirection: compact ? "column" : "row",
                  alignItems: compact ? "stretch" : "flex-start",
                  gap: 18,
                }}
              >
                <View
                  style={{
                    flex: compact ? undefined : 1,
                    minWidth: 0,
                    gap: 16,
                  }}
                >
                  <Attention />
                  <Panel>
                    <Title>
                      {project.ledgerPath ? "Batch workflow" : "Project issues"}
                    </Title>
                    {project.issues.length === 0 && (
                      <Copy small>No issues configured.</Copy>
                    )}
                    {project.issues.map((i) => (
                      <IssueRow key={i.number} issue={i} compact={compact} />
                    ))}
                  </Panel>
                </View>
                <View
                  style={{
                    width: compact ? "100%" : 248,
                    minWidth: 0,
                    gap: 16,
                  }}
                >
                  <Panel>
                    <Title>Project conversations</Title>
                    <Conversation
                      role="Main Discussion"
                      binding={project.mainDiscussion}
                      id="project-main"
                    />
                    {(project.coordinator || project.ledgerPath) && (
                      <Conversation
                        role="Coordinator"
                        binding={project.coordinator}
                        id="project-coordinator"
                      />
                    )}
                    {project.issues
                      .filter((i) => i.context?.focused)
                      .map((i) => (
                        <Action
                          key={i.number}
                          id={"project-focus-" + i.number}
                          arrow
                          label={`Focused discussion · #${i.number}`}
                          onPress={() =>
                            visit(
                              i.number,
                              "focused",
                              "project-focus-" + i.number,
                            )
                          }
                        />
                      ))}
                  </Panel>
                  <Panel>
                    <Title>Sources</Title>
                    <Copy small>GitHub · {repo}</Copy>
                    <Copy small>
                      Paseo · {host.label} · {online ? "connected" : "offline"}
                    </Copy>
                    <Copy small>
                      {project.ledgerPath
                        ? `Coordination ledger · ${data.ledger.status}`
                        : "No coordination ledger configured."}
                    </Copy>
                    {data.ledger.last && (
                      <Copy small>
                        Ledger last observed{" "}
                        {dateLabel(data.ledger.last.observedAt)}
                        {data.ledger.last.modifiedAt
                          ? ` · file modified ${dateLabel(data.ledger.last.modifiedAt)}`
                          : ""}
                      </Copy>
                    )}
                    <SourceLink
                      label="Open repository on GitHub"
                      url={githubUrl(repo)}
                    />
                    {online && (
                      <Action
                        label="Open configuration"
                        onPress={openConfiguration}
                      />
                    )}
                  </Panel>
                </View>
              </View>
            </>
          )}
        </View>
      </Routes.Provider>
    </Data.Provider>
  );
}
