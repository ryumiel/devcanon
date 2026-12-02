import type { PluginScreenParams } from "@getpaseo/plugin/client";

const returns = new Map<string, PluginScreenParams>();

// Native openAgent replaces the plugin route on Paseo 0.18.2. Its sidebar
// is the supported path back. Consume a return once on the originating host.
export function rememberSessionReturn(
  hostId: string,
  params: PluginScreenParams,
  opener: string,
) {
  returns.set(hostId, {
    ...params,
    returnFocus: opener,
    returnVisit: String(Date.now()),
  });
}
export function takeSessionReturn(hostId: string) {
  const params = returns.get(hostId);
  returns.delete(hostId);
  return params;
}
