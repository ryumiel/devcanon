import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { pathToFileURL } from "node:url";

const waits = new Set(["owner_result", "external_event", "user_confirmation"]);

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function record(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function read(file, { relayInput = false } = {}) {
  const bytes = readFileSync(file);
  const json = bytes.toString("utf8");
  // Relay startup and ingress parse the saved JSON without stripping a BOM.
  if (relayInput)
    check(
      !json.startsWith("\uFEFF"),
      "Relay JSON must not contain a UTF-8 BOM",
    );
  return {
    digest: createHash("sha256").update(bytes).digest("hex"),
    value: JSON.parse(json.replace(/^\uFEFF/, "")),
  };
}

function ledger(file, options) {
  check(lstatSync(file).isFile(), "Expected a regular ledger file");
  const snapshot = read(file, options);
  check(Array.isArray(snapshot.value?.items), "Expected ledger items");
  return snapshot;
}

function diagnoseMergeWait(item, items) {
  const wait = item.wait_detail;
  if (item.wait_reason !== "external_event" || wait?.kind !== "pr_merge")
    return {};
  const { predecessor, pr } = wait;
  const uncertain = (reason) => ({
    merge_wait: { state: "insufficient_evidence", reason },
  });
  if (
    typeof predecessor !== "string" ||
    !predecessor.trim() ||
    predecessor === item.source_issue_identifier ||
    typeof pr !== "string" ||
    !/^https:\/\/[^/\s?#]+\/[^/\s?#]+\/[^/\s?#]+\/pull\/[1-9]\d*$/.test(pr)
  ) {
    return uncertain("invalid_wait_reference");
  }
  const matches = items.filter(
    (producer) => producer.source_issue_identifier === predecessor,
  );
  if (matches.length !== 1)
    return uncertain("missing_or_ambiguous_predecessor");
  const producer = matches[0];
  const merge = producer.closeout?.merge;
  if (pr !== producer.pr_url || pr !== merge?.pr)
    return uncertain("unconfirmed_pr_merge");
  if (
    typeof merge.commit !== "string" ||
    !/^[0-9a-f]{40}$/i.test(merge.commit)
  ) {
    return uncertain("missing_merge_commit");
  }
  return {
    merge_wait: {
      state: "recorded_merge",
      predecessor,
      pr,
      commit: merge.commit,
    },
  };
}

export function inspect(file) {
  const { digest, value } = ledger(file);
  return {
    digest,
    repository: value.repository,
    controller: value.controller,
    items: value.items.map((item) => ({
      issue: item.source_issue_identifier,
      owner:
        (value.controller?.host === "opencode"
          ? item.owner_session_id
          : item.owner_thread_id) ?? null,
      host: item.owner_host_id ?? null,
      wait: item.wait_reason ?? null,
      detail: item.wait_detail ?? null,
      next: item.next_action ?? null,
      ...diagnoseMergeWait(item, value.items),
    })),
  };
}

function updateItem(items, change, repository) {
  const { issue, set = {}, unset = [] } = change;
  check(
    typeof issue === "string" && issue.length > 0,
    "Missing issue identity",
  );
  const matches = items.filter(
    (item) => item.source_issue_identifier === issue,
  );
  check(matches.length === 1, `Missing or ambiguous issue: ${issue}`);
  check(record(set) && Array.isArray(unset), "Invalid field update");
  const item = matches[0];
  const reserved = [
    "source_issue_identifier",
    "source_provider",
    "repo",
    "number",
    "__proto__",
    "prototype",
    "constructor",
  ];
  for (const key of [...Object.keys(set), ...unset]) {
    check(
      typeof key === "string" && key.length && !reserved.includes(key),
      "Invalid update field",
    );
  }
  check(
    !unset.some((key) => Object.hasOwn(set, key)),
    "Conflicting set and unset fields",
  );
  if (Object.hasOwn(set, "wait_reason") && set.wait_reason !== null)
    check(waits.has(set.wait_reason), "Unknown wait reason");

  if (issue.startsWith("github:")) {
    const prefix = `github:${repository}#`;
    const validId = (id) =>
      typeof id === "string" &&
      id.startsWith(prefix) &&
      /^[1-9]\d*$/.test(id.slice(prefix.length));
    check(validId(issue), "Issue repository mismatch or invalid number");
    if (Object.hasOwn(set, "source_state")) {
      const state = String(set.source_state).toUpperCase();
      check(state === "OPEN" || state === "CLOSED", "Invalid GitHub state");
      set.source_state = state;
    }
    if (Object.hasOwn(set, "pr_identifier") && set.pr_identifier !== null) {
      const id = set.pr_identifier;
      if (
        (Number.isSafeInteger(id) || typeof id === "string") &&
        /^[1-9]\d*$/.test(String(id))
      )
        set.pr_identifier = prefix + id;
      check(validId(set.pr_identifier), "Invalid PR identifier");
    }
  }
  for (const key of unset) delete item[key];
  Object.assign(item, set);
}

function codexController(controller) {
  return (
    record(controller) &&
    [undefined, "local", "codex"].includes(controller.host) &&
    [undefined, "codex"].includes(controller.client) &&
    !Object.hasOwn(controller, "session_id") &&
    !Object.hasOwn(controller, "service_id") &&
    typeof controller.thread_id === "string" &&
    /^\S+$/.test(controller.thread_id)
  );
}

function matchesController(controller, expected) {
  const { CODEX_THREAD_ID, OPENCODE_SESSION_ID } = process.env;
  if (codexController(controller)) {
    return (
      OPENCODE_SESSION_ID === undefined &&
      expected === controller.thread_id &&
      expected === CODEX_THREAD_ID
    );
  }
  // This checks the local binding only. The controller must verify the live
  // top-level record on the bound service separately.
  return (
    CODEX_THREAD_ID === undefined &&
    record(controller) &&
    record(expected) &&
    [controller, expected].every(
      (binding) =>
        Object.keys(binding).length === 3 &&
        binding.host === "opencode" &&
        typeof binding.session_id === "string" &&
        /^ses_\S+$/.test(binding.session_id) &&
        typeof binding.service_id === "string" &&
        /^\S+$/.test(binding.service_id),
    ) &&
    expected.service_id === controller.service_id &&
    expected.session_id === controller.session_id &&
    expected.session_id === OPENCODE_SESSION_ID
  );
}

function checkOwnerSeparation({ controller, items }) {
  if (controller.host !== "opencode") return;
  check(
    items.every(
      (item) =>
        item.owner_session_id !== controller.session_id &&
        item.owner_thread_id !== controller.session_id,
    ),
    "Controller cannot be a batch owner",
  );
}

export function apply(file, change) {
  check(
    record(change) && Array.isArray(change.items) && change.items.length,
    "Expected a nonempty change set",
  );
  const lockPath = `${file}.lock`;
  const lock = openSync(lockPath, "wx", 0o600);
  let temporary;
  try {
    const { digest, value } = ledger(file);
    check(change.digest === digest, "Ledger changed; read and reconcile again");
    check(
      matchesController(value.controller, change.controller),
      "Controller binding mismatch",
    );
    checkOwnerSeparation(value);
    const unique = new Set();
    for (const item of change.items) {
      check(
        record(item) && !unique.has(item.issue),
        "Invalid or duplicate item update",
      );
      unique.add(item.issue);
      updateItem(value.items, structuredClone(item), value.repository);
    }
    checkOwnerSeparation(value);
    if (Object.hasOwn(value, "summary") || Object.hasOwn(change, "summary")) {
      check(
        Object.hasOwn(change, "summary"),
        "Supply the reconciled batch summary",
      );
      value.summary = change.summary;
    }
    const serialized = `${JSON.stringify(value, null, 2)}\n`;
    const target = `${file}.${randomUUID()}.tmp`;
    const out = openSync(target, "wx", lstatSync(file).mode & 0o777);
    temporary = target;
    try {
      writeFileSync(out, serialized);
      fsyncSync(out);
    } finally {
      closeSync(out);
    }
    renameSync(target, file);
    temporary = undefined;
    const saved = inspect(file);
    check(
      saved.digest === createHash("sha256").update(serialized).digest("hex"),
      "Uncertain write; reread before acting",
    );
    return saved;
  } finally {
    try {
      if (temporary) unlinkSync(temporary);
    } finally {
      closeSync(lock);
      unlinkSync(lockPath);
    }
  }
}

async function coverage(config, item, facts) {
  const { registeredLocalOwner } = await import("./github-push-relay.mjs");
  check(
    typeof config?.base_branch === "string" &&
      config.base_branch &&
      typeof facts?.base === "string" &&
      facts.base,
    "Missing base binding",
  );
  const required = facts.required_workflow_ids;
  check(
    required === null ||
      (Array.isArray(required) &&
        required.every((id) => Number.isSafeInteger(id) && id > 0)),
    "Supply verified workflow IDs or null",
  );
  return {
    base_matches: config.base_branch === facts.base,
    local_owner: registeredLocalOwner(item, config.coordinator_thread),
    required_workflow_ids_outside_monitor:
      required === null
        ? null
        : required.filter((id) => id !== config.ci_workflow_id),
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href
) {
  try {
    const [action, file, input, factsFile] = process.argv.slice(2);
    if (action === "--help" && !file) {
      process.stdout.write(
        readFileSync(
          new URL("../references/batch-ledger-usage.md", import.meta.url),
          "utf8",
        ),
      );
      process.exit(0);
    }
    let result;
    if (action === "inspect" && file && !input) result = inspect(file);
    else if (action === "apply" && file && input && !factsFile)
      result = apply(file, read(input).value);
    else if (
      (action === "coverage" || action === "binding") &&
      file &&
      input &&
      factsFile
    ) {
      const options = { relayInput: action === "binding" };
      const config = read(input, options).value;
      const facts = read(factsFile).value;
      const { value, digest } = ledger(file, options);
      check(
        value.monitor?.mode === "github_push" &&
          codexController(value.controller) &&
          value.controller.host === "local" &&
          config.repository === value.repository &&
          config.coordinator_thread === value.controller?.thread_id,
        "Relay binding mismatch",
      );
      const items = value.items.filter(
        (item) => item.source_issue_identifier === facts.issue,
      );
      check(items.length === 1, "Missing or ambiguous registered issue");
      if (action === "binding") {
        const { inspectBinding } = await import("./github-push-relay.mjs");
        check(
          value.items.every(
            (item) =>
              typeof item?.source_issue_identifier === "string" &&
              item.source_issue_identifier.trim(),
          ),
          "Ledger item is missing its issue identity",
        );
        result = {
          digest,
          issue: facts.issue,
          event: facts.event,
          ...inspectBinding(config, value, facts),
        };
      } else result = await coverage(config, items[0], facts);
    } else
      throw new Error(
        "Usage: batch-ledger.mjs inspect LEDGER | apply LEDGER CHANGE | coverage LEDGER CONFIG FACTS | binding LEDGER CONFIG FACTS",
      );
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
