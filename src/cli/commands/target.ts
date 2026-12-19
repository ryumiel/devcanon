import { loadConfig } from "../../config/load.js";
import { TARGETS, type Target } from "../../config/schema.js";
import { UserError } from "../../utils/errors.js";

export function singleTarget(value: string, previous?: string): string {
  if (previous !== undefined)
    throw new UserError("Specify --target only once.");
  return value;
}

export async function loadTargetConfig(
  globalOpts: Record<string, unknown>,
  value?: string,
) {
  const target: Target | undefined = TARGETS.find((name) => name === value);
  if (value !== undefined && !target) {
    throw new UserError(
      `Invalid target "${value}". Must be one of: ${TARGETS.join(", ")}.`,
    );
  }
  const strict = (globalOpts.strict as boolean) ?? false;
  const config = await loadConfig(
    globalOpts.config as string | undefined,
    strict,
  );
  if (target === "opencode" && !config.targets.opencode.enabled) {
    throw new UserError(
      "OpenCode is disabled. Set targets.opencode.enabled to true before using --target opencode.",
    );
  }
  if (
    target &&
    config.targets.opencode.enabled &&
    !config.targets[target].enabled
  ) {
    throw new UserError(
      `Target "${target}" is disabled in this OpenCode configuration.`,
    );
  }
  return { config, strict, target };
}
