import type { PluginScreenProps } from "@getpaseo/plugin/client";
import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { View } from "react-native";
import { verifyDestination } from "../shared/destination.ts";
import type { Binding } from "../shared/settings.ts";
import { Action, Copy } from "./overview-ui.tsx";
import { useData } from "./project-source.ts";
import type { QuestionObservation } from "../shared/session-observation.ts";
import {
  readAgent,
  verifyPendingPermission,
  verifyPendingQuestions,
} from "./read-agent.ts";
export type Detail = "issue" | "evidence" | "focused";
export type RouteActions = {
  navigation: PluginScreenProps["navigation"];
  visit: (number: number, detail: Detail, opener: string) => void;
  remember: (id: string) => void;
  reload: () => void;
};
export const Routes = createContext<RouteActions | null>(null);
export function useRoutes() {
  const value = useContext(Routes);
  if (!value) throw Error("Project navigation is missing.");
  return value;
}
export function Conversation({
  binding,
  role,
  label,
  id,
  primary = false,
  permission,
  questions,
  referencedQuestions,
  expiresAt,
  eligible,
}: {
  binding?: Binding;
  role: string;
  label?: string;
  id: string;
  primary?: boolean;
  permission?: string;
  questions?: readonly QuestionObservation[];
  referencedQuestions?: readonly QuestionObservation[];
  expiresAt?: number;
  eligible?: () => Promise<boolean>;
}) {
  const { lookup, online, host, refresh } = useData();
  const { navigation, remember, reload } = useRoutes();
  const { state, last } = lookup(binding);
  const [error, setError] = useState(false);
  const [checking, setChecking] = useState(false);
  const locked = useRef(false);
  const lifetime = useRef<AbortController>(null);
  useLayoutEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    locked.current = false;
    setError(false);
    setChecking(false);
    return () => controller.abort();
  }, [
    binding?.serverId,
    binding?.agentId,
    online,
    refresh,
    permission,
    state,
    id,
  ]);
  async function open() {
    const signal = lifetime.current?.signal;
    if (!binding || !navigation || !signal || signal.aborted || locked.current)
      return;
    locked.current = true;
    setChecking(true);
    try {
      // For a native request, verify its pending state after the ledger.
      const allowed =
        !(questions?.length || permission) || !eligible || (await eligible());
      if (signal.aborted) return;
      const verified =
        allowed &&
        (questions?.length
          ? await verifyPendingQuestions(
              binding,
              host.id,
              online,
              questions,
              referencedQuestions,
            )
          : permission
            ? await verifyPendingPermission(
                binding,
                host.id,
                online,
                permission,
              )
            : (await verifyDestination(
                binding,
                host.id,
                online,
                readAgent,
                eligible,
              )) === "verified");
      if (!verified || (expiresAt !== undefined && expiresAt <= Date.now())) {
        if (!signal.aborted) {
          setError(true);
          reload();
        }
        return;
      }
      if (signal.aborted) return;
      remember(id);
      navigation.openAgent({
        ...binding,
        focusHost: navigation.supportsFocusHost,
      });
    } catch {
      if (!signal.aborted) {
        setError(true);
        reload();
      }
    } finally {
      if (!signal.aborted) {
        locked.current = false;
        setChecking(false);
      }
    }
  }
  if (!binding)
    return <Copy small>{role} unavailable · no binding configured.</Copy>;
  if (
    !online ||
    binding.serverId !== host.id ||
    state !== "current" ||
    !navigation
  )
    return (
      <Copy small>
        {role} ·{" "}
        {!online
          ? "host offline"
          : binding.serverId !== host.id
            ? "binding belongs to another host"
            : state === "loading"
              ? "checking session…"
              : "session unavailable"}
      </Copy>
    );
  return (
    <View>
      <Action
        id={id}
        primary={primary}
        arrow
        label={
          checking
            ? `Checking ${role.toLowerCase()}…`
            : (label ?? `Open ${role.toLowerCase()}`)
        }
        onPress={() => void open()}
      />
      {error && (
        <Copy small>
          The destination could not be verified. Refresh sources to check again.
        </Copy>
      )}
      {!primary && !label && last?.title && <Copy small>{last.title}</Copy>}
    </View>
  );
}
