import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useSettings } from "@getpaseo/plugin/client";
import { useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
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

    if (await settings.save(parsed.data, draft.revision)) setDraft(undefined);
  }

  return (
    <View style={{ gap: 12 }}>
      <Text selectable style={{ color: colors.foreground }}>
        Paseo host ID: {host.id}
      </Text>
      <Text style={{ color: colors.foreground }}>
        Paste the project configuration JSON. Use the Paseo host and agent IDs
        for each existing conversation.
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
      {draft && (
        <Pressable
          accessibilityRole="button"
          disabled={settings.saving}
          onPress={() => {
            setDraft(undefined);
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
