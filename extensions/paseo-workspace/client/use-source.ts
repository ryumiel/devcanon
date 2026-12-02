import { useEffect, useState } from "react";

type ReadState<T> = {
  status: "loading" | "ready" | "unavailable";
  last: T | null;
};

// Retain a bounded last observation when native screen navigation remounts
// the plugin component. Callers include the host, source and settings revision.
const observations = new Map<string, unknown>();

export function useSource<T>(
  key: string,
  online: boolean,
  refresh: number,
  read: () => Promise<T | null>,
): ReadState<T> {
  const [state, setState] = useState<(ReadState<T> & { token: string }) | null>(
    null,
  );
  const token = JSON.stringify([key, online, refresh]);
  const last = () => (observations.get(key) as T | undefined) ?? null;
  useEffect(() => {
    let active = true;
    if (online) {
      setState({ token, status: "loading", last: last() });
      const finish = (result: T | null) => {
        if (!active) return;
        if (result !== null) {
          observations.delete(key);
          observations.set(key, result);
          if (observations.size > 128)
            observations.delete(observations.keys().next().value!);
        }
        setState({
          token,
          status: result === null ? "unavailable" : "ready",
          last: last(),
        });
      };
      void read().then(finish, () => finish(null));
    }
    return () => {
      active = false;
    };
  }, [token, read]);
  return online && state?.token === token
    ? state
    : { status: online ? "loading" : "unavailable", last: last() };
}
