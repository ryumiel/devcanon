import {
  type ModelProfile,
  ModelProfileSchema,
  type ModelProfiles,
  type Target,
} from "../config/schema.js";

/** Resolve the model for a profile and target. Effort is configured separately. */
export function resolveProfileModel(
  profile: ModelProfile,
  target: Target,
  profiles: ModelProfiles,
): string {
  const name = ModelProfileSchema.parse(profile);
  const entry = profiles[name];
  if (!Object.hasOwn(profiles, name) || !entry || !(target in entry)) {
    throw new Error(`Model profile "${name}" has no ${target} model`);
  }

  if (target === "opencode") {
    if (!entry.opencode)
      throw new Error(`Model profile "${name}" has no opencode model`);
    return entry.opencode;
  }
  return target === "claude" && "claude" in entry ? entry.claude : entry.codex;
}
