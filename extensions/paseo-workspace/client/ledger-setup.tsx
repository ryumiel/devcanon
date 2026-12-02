import {
  type PluginSurfaceProps,
  type SettingsState,
  useRpc,
} from "@getpaseo/plugin/client";
import { useRef, useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import { projectLedger } from "../shared/ledger.ts";
import { type configuration, ledgerPath } from "../shared/settings.ts";

type Props = Pick<PluginSurfaceProps, "theme" | "host"> & {
  settings: Extract<SettingsState<typeof configuration>, { status: "ready" }>;
  finish: (notice: string) => void;
};

export function LedgerSetup({ settings, host, theme, finish }: Props) {
  const [base] = useState(() => ({
    projects: settings.values.projects,
    revision: settings.revision,
  }));
  const first = base.projects.length === 1 ? base.projects[0] : undefined;
  const [repository, setRepository] = useState(first?.repository ?? "");
  const [path, setPath] = useState(first?.ledgerPath ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef(false);
  const read = useRpc(projectLedger);
  const color = theme.colors.foreground;

  function button(label: string, press: () => void, disabled = false) {
    return (
      <Pressable
        key={label}
        accessibilityRole="button"
        disabled={disabled || busy}
        onPress={press}
        style={{
          minHeight: 44,
          justifyContent: "center",
          opacity: disabled || busy ? 0.5 : 1,
        }}
      >
        <Text style={{ color }}>{label}</Text>
      </Pressable>
    );
  }

  async function save() {
    if (pending.current || !repository) return;
    const parsed = ledgerPath.safeParse(path.trim());
    if (!parsed.success) {
      setError(parsed.error.issues[0].message);
      return;
    }
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      const projects = base.projects.map((project) =>
        project.repository === repository
          ? { ...project, ledgerPath: parsed.data }
          : project,
      );
      if (!(await settings.save({ projects }, base.revision))) {
        setError("Save failed. Cancel and reopen to load the latest settings.");
        return;
      }
      const snapshot = await read({ repository }).catch(() => null);
      finish(
        snapshot?.status === "ready"
          ? `Ledger connected. Matched ${snapshot.items.length} configured issues in ${repository}.`
          : "Path saved. The host could not read a matching ledger. Check its path, file access and repository.",
      );
    } catch {
      setError(
        "Could not confirm the save. Cancel and reopen to inspect the current settings.",
      );
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return (
    <View style={{ gap: 8 }}>
      <Text accessibilityRole="header" style={{ fontSize: 20, color }}>
        Connect coordination ledger
      </Text>
      {base.projects.length === 0 && (
        <Text style={{ color }}>Register a project first.</Text>
      )}
      {!first &&
        base.projects.map((project) =>
          button(project.repository, () => {
            setRepository(project.repository);
            setPath(project.ledgerPath ?? "");
            setError("");
          }),
        )}
      {repository && (
        <>
          <Text style={{ color }}>
            {repository} · {host.label}
          </Text>
          <Text style={{ color }}>
            Paste the absolute path on this host to the batch’s ledger.json
            under .ephemeral.
          </Text>
          <TextInput
            accessibilityLabel="Coordination ledger path"
            value={path}
            onChangeText={setPath}
            editable={!busy}
            autoCapitalize="none"
            autoCorrect={false}
            style={{
              minHeight: 44,
              borderWidth: 1,
              padding: 8,
              borderColor: theme.colors.foregroundMuted,
              color,
            }}
          />
          {button(
            busy ? "Checking ledger…" : "Save and check ledger",
            () => void save(),
            !path.trim(),
          )}
        </>
      )}
      {error && (
        <Text accessibilityRole="alert" style={{ color }}>
          {error}
        </Text>
      )}
      {button("Cancel", () => finish(""))}
    </View>
  );
}
