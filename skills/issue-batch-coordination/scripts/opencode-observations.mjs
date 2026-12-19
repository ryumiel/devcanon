// Compare fresh V2 reads with independently retained bindings. No host effects
// or approval decisions belong here.
function present(value) {
  return typeof value === "string" && value.trim().length > 0;
}

export function verifyRoot(session, binding, archived = false) {
  if (
    !present(binding?.id) ||
    !present(binding.projectID) ||
    !present(binding.directory) ||
    session?.id !== binding.id ||
    session.parentID != null ||
    session.projectID !== binding.projectID ||
    session.location?.directory !== binding.directory ||
    !Number.isFinite(session.time?.created) ||
    session.time.created <= 0 ||
    typeof archived !== "boolean" ||
    (archived
      ? !(Number.isFinite(session.time.archived) && session.time.archived > 0)
      : session.time.archived != null)
  )
    throw new Error("OpenCode root binding or archive state mismatch");
}

export function verifyOwner(session, binding, archived = false) {
  verifyRoot(session, binding, archived);
  if (
    binding.id === binding.controller ||
    ["controller", "repository", "issue", "route"].some(
      (key) =>
        !present(binding[key]) || session.metadata?.[key] !== binding[key],
    )
  )
    throw new Error("OpenCode owner assignment mismatch");
}

export function verifyQueued(inbox, ownerID, dispatch) {
  const matches = inbox.filter((entry) => entry.id === dispatch.id);
  if (
    !present(ownerID) ||
    !present(dispatch.id) ||
    !present(dispatch.text) ||
    matches.length !== 1 ||
    matches[0].type !== "user" ||
    matches[0].sessionID !== ownerID ||
    matches[0].payload?.text !== dispatch.text
  )
    throw new Error("Unconfirmed OpenCode dispatch");
}
