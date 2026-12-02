import type {
  PluginClientContext,
  PluginSidebarItemProps,
} from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { ConfigurationScreen } from "./client/configuration.tsx";
import { WorkspaceScreen } from "./client/workspace.tsx";

import { takeSessionReturn } from "./client/session-return.ts";

function WorkspaceItem({
  host,
  currentScreen,
  openScreen,
}: PluginSidebarItemProps) {
  return (
    <SidebarRow
      icon="FolderGit2"
      active={currentScreen?.screenId === "workspace"}
      onPress={() =>
        openScreen({
          screenId: "workspace",
          params: takeSessionReturn(host.id),
        })
      }
    />
  );
}

export default function contribute(client: PluginClientContext) {
  const removeScreen = client.addScreen({
    id: "workspace",
    title: "DevCanon",
    Component: (props) => (
      <WorkspaceScreen
        {...props}
        openConfiguration={() => client.openSettings("configuration")}
        openSelection={(params) =>
          client.openScreen({ screenId: "workspace", params })
        }
      />
    ),
  });
  const removeSidebar = client.addSidebarHeaderItem({
    id: "workspace",
    title: "DevCanon",
    Component: WorkspaceItem,
  });
  const removeSettings = client.addSettingsScreen({
    id: "configuration",
    title: "Configuration",
    icon: "Settings",
    Component: ConfigurationScreen,
  });
  return () => {
    removeSidebar();
    removeScreen();
    removeSettings();
  };
}
