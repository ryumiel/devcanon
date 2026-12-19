import {
  type ModelProfile,
  ModelProfileSchema,
  type ModelProfiles,
  type Target,
} from "../config/schema.js";
import { UserError } from "../utils/errors.js";

/** Resolve the model for a profile and target. Effort is configured separately. */
export function resolveProfileModel(
  profile: ModelProfile,
  target: Target,
  profiles: ModelProfiles,
  sourcePath?: string,
): string {
  const name = ModelProfileSchema.parse(profile);
  const entry = profiles[name];
  if (target === "opencode") {
    if (!Object.hasOwn(profiles, name) || !entry?.opencode) {
      throw new UserError(
        `Model profile "${name}" has no opencode model — missing modelProfiles.${name}.opencode binding`,
        sourcePath,
      );
    }
    return entry.opencode;
  }
  if (!Object.hasOwn(profiles, name) || !entry || !(target in entry)) {
    throw new Error(`Model profile "${name}" has no ${target} model`);
  }

  return target === "claude" && "claude" in entry ? entry.claude : entry.codex;
}
