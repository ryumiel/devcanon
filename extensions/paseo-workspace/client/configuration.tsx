import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useSettings } from "@getpaseo/plugin/client";
import { useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import { HandoffSetup } from "./handoff-setup.tsx";
import { ProjectSetup } from "./project-setup.tsx";
import { LedgerSetup } from "./ledger-setup.tsx";
import { BindOwner } from "./bind-owner.tsx";
import { configuration, workspaceSettings } from "../shared/settings.ts";

type Settings = ReturnType<typeof useSettings<typeof configuration>>;
type EditableSettings = Extract<Settings, { status: "ready" | "invalid" }>;

export function ConfigurationScreen({ host, theme }: PluginSurfaceProps) {
  const settings = useSettings(workspaceSettings);
  if (settings.status === "loading" || settings.status === "error") {
    return (
      <View style={{ gap: 12 }}>
        <Text style={{ color: theme.colors.foreground }}>
          {settings.status === "loading"
            ? "Loading configuration…"
            : "Configuration is unavailable."}
        </Text>
        {settings.status === "error" && (
          <Pressable
            accessibilityRole="button"
            onPress={() => void settings.reload()}
          >
            <Text style={{ color: theme.colors.foreground }}>Retry</Text>
          </Pressable>
        )}
      </View>
    );
  }
  return (
    <ConfigurationEditor
      key={host.id}
      host={host}
      theme={theme}
      settings={settings}
    />
  );
}

function ConfigurationEditor({
  host,
  theme,
  settings,
}: Pick<PluginSurfaceProps, "host" | "theme"> & {
  settings: EditableSettings;
}) {
  const [draft, setDraft] = useState<{
    text: string;
    revision: EditableSettings["revision"];
  }>();
  const [error, setError] = useState("");
  const colors = theme.colors;
  const saved =
    settings.status === "ready" ? settings.values : { projects: [] };

  const [mode, setMode] = useState<
    "menu" | "binding" | "ledger" | "project" | "handoff" | "json"
  >("menu");
  const [notice, setNotice] = useState("");
  const editors = {
    project: ProjectSetup,
    ledger: LedgerSetup,
    handoff: HandoffSetup,
  };
  if (
    (mode === "project" || mode === "ledger" || mode === "handoff") &&
    settings.status === "ready"
  ) {
    const Editor = editors[mode];
    return (
      <Editor
        host={host}
        theme={theme}
        settings={settings}
        finish={(message) => {
          setNotice(message);
          setMode("menu");
          if (!message) void settings.reload();
        }}
      />
    );
  }
  if (mode === "binding" && settings.status === "ready") {
    return (
      <BindOwner
        host={host}
        theme={theme}
        settings={settings}
        finish={(saved) => {
          setMode("menu");
          setNotice(saved ? "Owner binding saved." : "");
          if (!saved) void settings.reload();
        }}
      />
    );
  }
  if (mode === "menu" && settings.status === "ready") {
    return (
      <View style={{ gap: 12 }}>
        <Text style={{ color: colors.foreground }}>
          Workspace configuration on {host.label}
        </Text>
        {notice && <Text style={{ color: colors.foreground }}>{notice}</Text>}
        <Pressable
          accessibilityRole="button"
          onPress={() => setMode("handoff")}
        >
          <Text style={{ color: colors.foreground }}>
            Record an investigation handoff
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          onPress={() => setMode("project")}
        >
          <Text style={{ color: colors.foreground }}>
            Register a project or bind conversations
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          onPress={() => setMode("binding")}
        >
          <Text style={{ color: colors.foreground }}>
            Register issue or change owner
          </Text>
        </Pressable>
        <Pressable accessibilityRole="button" onPress={() => setMode("ledger")}>
          <Text style={{ color: colors.foreground }}>
            Connect coordination ledger
          </Text>
        </Pressable>
        <Pressable accessibilityRole="button" onPress={() => setMode("json")}>
          <Text style={{ color: colors.foreground }}>
            Edit configuration JSON
          </Text>
        </Pressable>
      </View>
    );
  }

  async function save() {
    if (!draft || settings.saving) return;
    setError("");
    let decoded: unknown;
    try {
      decoded = JSON.parse(draft.text);
    } catch {
      setError("Enter valid JSON.");
      return;
    }
    const parsed = configuration.safeParse(decoded);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      setError(`${issue.path.join(".") || "Configuration"} — ${issue.message}`);
      return;
    }

    if (await settings.save(parsed.data, draft.revision)) {
      setDraft(undefined);
      setMode("menu");
      setNotice("Configuration saved.");
    }
  }

  return (
    <View style={{ gap: 12 }}>
      <Text selectable style={{ color: colors.foreground }}>
        Paseo host ID: {host.id}
      </Text>
      <Text style={{ color: colors.foreground }}>
        Paste the project configuration JSON. Use the Paseo host and agent IDs
        for each existing conversation. To connect a coordination ledger, set
        the project’s ledgerPath to the canonical absolute path of its
        ledger.json under .ephemeral on this host.
      </Text>
      {settings.status === "invalid" && (
        <Text accessibilityRole="alert" style={{ color: colors.foreground }}>
          Saved configuration is invalid. Saving valid JSON replaces it.
        </Text>
      )}
      <TextInput
        accessibilityLabel="Workspace configuration JSON"
        multiline
        autoCapitalize="none"
        autoCorrect={false}
        editable={!settings.saving}
        value={draft?.text ?? JSON.stringify(saved, null, 2)}
        onChangeText={(text) =>
          setDraft({ text, revision: draft?.revision ?? settings.revision })
        }
        style={{
          minHeight: 160,
          padding: 12,
          borderWidth: 1,
          borderColor: colors.foregroundMuted,
          color: colors.foreground,
          textAlignVertical: "top",
        }}
      />
      {(error || settings.saveError) && (
        <Text accessibilityRole="alert" style={{ color: colors.foreground }}>
          {error ||
            "Save failed. To use the latest configuration, discard this draft and reload."}
        </Text>
      )}
      <Pressable
        accessibilityRole="button"
        disabled={!draft || settings.saving}
        onPress={() => void save()}
        style={{
          padding: 12,
          backgroundColor: draft ? colors.accent : colors.surface0,
        }}
      >
        <Text
          style={{
            color: draft ? colors.accentForeground : colors.foregroundMuted,
          }}
        >
          {settings.saving ? "Saving…" : "Save configuration"}
        </Text>
      </Pressable>
      {(draft || mode === "json") && (
        <Pressable
          accessibilityRole="button"
          disabled={settings.saving}
          onPress={() => {
            setDraft(undefined);
            setMode("menu");
            setNotice("");
            setError("");
            void settings.reload();
          }}
        >
          <Text style={{ color: colors.foreground }}>
            Discard draft and reload
          </Text>
        </Pressable>
      )}
    </View>
  );
}
