#!/usr/bin/env node
import { execFile } from "node:child_process";
import { createHmac, timingSafeEqual } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs, promisify } from "node:util";

const execute = promisify(execFile);
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const sha = /^[0-9a-f]{40}$/;
const maxBody = 1024 * 1024;
const waits = new Set(["owner_result", "external_event"]);
const outcomes = new Set(["success", "failure", "cancelled"]);
const pullQuery = [
  "query=query($owner: String!, $repo: String!, $number: Int!) {",
  "repository(owner: $owner, name: $repo) { pullRequest(number: $number) {",
  "state headRefOid headRefName baseRefName merged closedAt",
  "headRepository { nameWithOwner } mergeCommit { oid }",
  "closingIssuesReferences(first: 20) {",
  "nodes { number repository { nameWithOwner } } pageInfo { hasNextPage }",
  "} } } }",
].join(" ");

function positive(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function matches(pattern, value) {
  return typeof value === "string" && pattern.test(value);
}

function text(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function readJson(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

function validateConfig(config) {
  if (
    !matches(/^[\w.-]+\/[\w.-]+$/, config.repository) ||
    config.repository
      .split("/")
      .some((part) => part === "." || part === "..") ||
    !positive(config.repository_id) ||
    !matches(uuid, config.coordinator_thread) ||
    !text(config.base_branch) ||
    !positive(config.connector_id) ||
    !text(config.connector_login) ||
    (config.ci_workflow_id !== undefined && !positive(config.ci_workflow_id))
  ) {
    throw new Error("Invalid relay instance configuration");
  }
  return config;
}

function verdict(body) {
  if (!body.includes("<!-- codex-pull-request-review-summary -->")) return;
  const markers = [...body.matchAll(/^<!-- codex-review-state:v1 (.+) -->$/gm)];
  if (markers.length !== 1) return;
  const review = JSON.parse(markers[0][1]).code_review;
  if (
    review?.status !== "completed" ||
    !matches(sha, review.commit_sha) ||
    typeof review.has_any_findings !== "boolean" ||
    typeof review.has_unresolved_findings !== "boolean" ||
    (review.has_unresolved_findings && !review.has_any_findings)
  )
    return;
  return [
    review.commit_sha,
    review.has_any_findings,
    review.has_unresolved_findings,
  ];
}

export function registeredLocalOwner(item, coordinator) {
  return (
    item.owner_host_id === "local" &&
    matches(uuid, item.owner_thread_id) &&
    item.owner_thread_id !== coordinator
  );
}

function issueNumber(repo, identifier) {
  const prefix = `github:${repo}#`;
  if (!identifier.startsWith(prefix)) return;
  const suffix = identifier.slice(prefix.length);
  const issue = Number(suffix);
  if (positive(issue) && String(issue) === suffix) return issue;
}

function selectBinding(config, ledger, pull, number, lifecycle) {
  const repo = config.repository;
  if (pull && pull.baseRefName !== config.base_branch) return "base_mismatch";
  if (
    !ledger ||
    !pull ||
    pull.headRepository?.nameWithOwner !== repo ||
    !text(pull.headRefName)
  )
    return "no_unique_binding";
  const refs = pull.closingIssuesReferences;
  if (!refs || refs.pageInfo.hasNextPage) return "incomplete_links";
  const linked = new Set(
    refs.nodes
      .filter((node) => node.repository.nameWithOwner === repo)
      .map((node) => node.number),
  );
  if (linked.size > 1) return "multiple_links";
  const expectedPr = `github:${repo}#${number}`;
  const batch = ledger.items.filter((item) =>
    issueNumber(repo, item.source_issue_identifier),
  );
  let items = batch.filter(
    (item) =>
      item.pr_identifier === expectedPr ||
      linked.has(issueNumber(repo, item.source_issue_identifier)),
  );
  if (items.length === 0 && lifecycle === "opened" && refs.nodes.length === 0) {
    items = batch.filter((item) => item.branch_name === pull.headRefName);
  }
  if (items.length !== 1) return "no_unique_binding";
  const [item] = items;
  if (!text(item.source_state)) return "missing_source_state";
  if (item.owner_thread_id && !text(item.owner_host_id))
    return "missing_owner_host";
  if (text(item.owner_host_id) && item.owner_host_id !== "local")
    return "unsupported_owner_host";
  const issue = issueNumber(repo, item.source_issue_identifier);
  if (
    batch.filter(
      (entry) => entry.source_issue_identifier === item.source_issue_identifier,
    ).length !== 1
  )
    return "duplicate_issue";
  if (linked.size === 1 && !linked.has(issue)) return "issue_mismatch";
  if (item.source_state !== "OPEN") return "source_not_open";
  if (!registeredLocalOwner(item, config.coordinator_thread))
    return "invalid_owner";
  if (item.branch_name !== pull.headRefName) return "branch_mismatch";
  if (item.pr_identifier != null && item.pr_identifier !== expectedPr)
    return "pr_identifier_mismatch";
  if (!lifecycle && !waits.has(item.wait_reason)) return "wait_ineligible";
  return { issue, item };
}

// A snapshot can select a recipient, never prove an event or a delivery.
export function inspectBinding(config, ledger, { issue, event, pull }) {
  validateConfig(config);
  if (!["ci", "review", "opened", "closed"].includes(event))
    throw new Error("Expected ci, review, opened or closed");
  const refs = pull?.closingIssuesReferences;
  const snapshot = {};
  if (positive(pull?.number)) snapshot.number = pull.number;
  if (matches(sha, pull?.headRefOid)) snapshot.head = pull.headRefOid;
  if (
    !snapshot.number ||
    !snapshot.head ||
    !text(pull.repository?.nameWithOwner) ||
    !positive(pull.repository.databaseId) ||
    !text(pull.baseRefName) ||
    !text(pull.headRefName) ||
    !text(pull.headRepository?.nameWithOwner) ||
    !["OPEN", "CLOSED", "MERGED"].includes(pull.state) ||
    !Array.isArray(refs?.nodes) ||
    typeof refs.pageInfo?.hasNextPage !== "boolean" ||
    refs.nodes.some(
      (node) =>
        !positive(node?.number) || !text(node.repository?.nameWithOwner),
    )
  )
    return { ...snapshot, status: "unknown", reason: "incomplete_pull" };
  const reject = (reason) => ({ ...snapshot, status: "ineligible", reason });
  if (
    pull.repository.nameWithOwner !== config.repository ||
    pull.repository.databaseId !== config.repository_id
  )
    return reject("repository_mismatch");
  if (refs.pageInfo.hasNextPage)
    return { ...snapshot, status: "unknown", reason: "incomplete_links" };
  if ((event === "closed") !== (pull.state !== "OPEN"))
    return reject("state_mismatch");
  if (event === "ci" && !config.ci_workflow_id)
    return reject("unmonitored_workflow");
  const lifecycle =
    event === "opened" || event === "closed" ? event : undefined;
  const result = selectBinding(config, ledger, pull, pull.number, lifecycle);
  if (typeof result === "string") return reject(result);
  if (result.item.source_issue_identifier !== issue)
    return reject("issue_mismatch");
  return {
    ...snapshot,
    status: "eligible",
    recipient: lifecycle
      ? config.coordinator_thread
      : result.item.owner_thread_id,
  };
}

export class Relay {
  constructor({ config, database, ledger, secret, gitHub, send }) {
    this.config = validateConfig(config);
    this.database = database;
    this.ledgerFile = ledger;
    this.secret = secret;
    this.gitHub = gitHub;
    this.send = send;
    this.database.exec(
      "PRAGMA busy_timeout = 2000;" +
        "CREATE TABLE IF NOT EXISTS binding (id INTEGER PRIMARY KEY CHECK (id = 1), identity TEXT NOT NULL);" +
        "CREATE TABLE IF NOT EXISTS notices (delivery TEXT PRIMARY KEY, identity TEXT UNIQUE NOT NULL," +
        " state TEXT NOT NULL, queue_id TEXT);",
    );
    const identity = JSON.stringify([
      ledger,
      config.repository,
      config.repository_id,
      config.coordinator_thread,
    ]);
    this.database
      .prepare("INSERT OR IGNORE INTO binding VALUES (1, ?)")
      .run(identity);
    if (
      this.database.prepare("SELECT identity FROM binding WHERE id = 1").get()
        .identity !== identity
    ) {
      throw new Error(
        "Receipt state belongs to a different ledger or coordinator",
      );
    }
    this.database.exec(
      "CREATE TABLE IF NOT EXISTS delivery_outcomes (delivery TEXT UNIQUE NOT NULL, reason TEXT NOT NULL, receipt TEXT);" +
        "CREATE TRIGGER IF NOT EXISTS record_delivery_claim AFTER INSERT ON notices BEGIN " +
        "DELETE FROM delivery_outcomes WHERE delivery = NEW.delivery; " +
        "INSERT INTO delivery_outcomes (delivery, reason, receipt) VALUES (NEW.delivery, 'queue_claim', NEW.delivery); END;" +
        "CREATE TRIGGER IF NOT EXISTS trim_delivery_outcomes AFTER INSERT ON delivery_outcomes BEGIN " +
        "DELETE FROM delivery_outcomes WHERE rowid <= NEW.rowid - 1024; END;",
    );
  }

  record(delivery, reason, receipt = null) {
    this.database
      .prepare(
        "INSERT OR REPLACE INTO delivery_outcomes (delivery, reason, receipt) " +
          "VALUES (?, ?, COALESCE(?, (SELECT delivery FROM notices WHERE delivery = ?), " +
          "(SELECT receipt FROM delivery_outcomes WHERE delivery = ?)))",
      )
      .run(delivery, reason, receipt, delivery, delivery);
  }

  ledger() {
    const ledger = readJson(this.ledgerFile);
    if (
      ledger.repository !== this.config.repository ||
      ledger.controller?.host !== "local" ||
      ledger.controller.thread_id !== this.config.coordinator_thread ||
      ledger.monitor?.mode !== "github_push"
    )
      return;
    if (!Array.isArray(ledger.items))
      throw new Error("Opted-in ledger is missing its items array");
    for (const item of ledger.items) {
      if (!text(item?.source_issue_identifier))
        throw new Error("Ledger item is missing its issue identity");
    }
    return ledger;
  }

  async pull(number) {
    const [owner, repo] = this.config.repository.split("/");
    const result = await this.gitHub(
      "graphql",
      "-f",
      pullQuery,
      "-f",
      `owner=${owner}`,
      "-f",
      `repo=${repo}`,
      "-F",
      `number=${number}`,
    );
    return result.data?.repository?.pullRequest;
  }

  binding(pull, number, lifecycle) {
    const result = selectBinding(
      this.config,
      this.ledger(),
      pull,
      number,
      lifecycle,
    );
    if (result === "missing_source_state")
      throw new Error("Opted-in ledger item is missing its source state");
    if (result === "missing_owner_host")
      throw new Error("Registered ledger owner is missing its host");
    // Keep the public delivery diagnostic vocabulary stable.
    if (
      typeof result === "string" &&
      result !== "base_mismatch" &&
      result !== "unsupported_owner_host"
    )
      return "no_unique_binding";
    return result;
  }

  isConnector(user) {
    return (
      user?.id === this.config.connector_id &&
      user.login === this.config.connector_login
    );
  }

  async review(delivery, payload) {
    const { action, issue, comment, sender } = payload;
    if (
      (action !== "edited" && action !== "created") ||
      !issue?.pull_request ||
      !this.isConnector(comment?.user) ||
      !this.isConnector(sender)
    )
      return "review_event_ineligible";
    const number = issue.number;
    if (
      !positive(number) ||
      !positive(comment.id) ||
      typeof comment.body !== "string"
    )
      return "invalid_review_reference";
    const observed = verdict(comment.body);
    if (!observed) return "no_completed_review";
    const [head, findings, unresolved] = observed;
    const repo = this.config.repository;
    const live = await this.gitHub(
      `repos/${repo}/issues/comments/${comment.id}`,
    );
    if (
      live.id !== comment.id ||
      !this.isConnector(live.user) ||
      live.issue_url !==
        `https://api.github.com/repos/${repo}/issues/${number}` ||
      JSON.stringify(verdict(live.body)) !== JSON.stringify(observed)
    )
      return "live_review_mismatch";
    const pull = await this.pull(number);
    if (pull?.state !== "OPEN" || pull.headRefOid !== head)
      return "stale_pull_head";
    const binding = this.binding(pull, number);
    if (typeof binding === "string") return binding;
    const owner = binding.item.owner_thread_id;
    return this.queue(
      delivery,
      [repo, number, "review", head, owner, findings, unresolved],
      owner,
      [
        `GitHub Connector review for ${repo} issue #${binding.issue}, PR #${number}, head ${head}.`,
        `Code review completed. Findings: ${findings}. Unresolved findings: ${unresolved}.`,
        `Source: https://github.com/${repo}/pull/${number}#issuecomment-${comment.id}.`,
        `Delivery: ${delivery}. Verify the current review and PR head through your owning workflow.`,
        "Report a new actionable outcome through the existing owner reporting path. This notice is evidence only.",
      ],
    );
  }

  async ci(delivery, payload) {
    const workflow = this.config.ci_workflow_id;
    const reported = payload.workflow_run;
    if (!workflow || reported?.workflow_id !== workflow)
      return "unmonitored_workflow";
    if (
      payload.action !== "completed" ||
      reported.event !== "pull_request" ||
      reported.status !== "completed" ||
      !outcomes.has(reported.conclusion) ||
      !positive(reported.id) ||
      !positive(reported.run_attempt) ||
      !matches(sha, reported.head_sha)
    )
      return "workflow_event_ineligible";
    const {
      repository: repo,
      repository_id: repoId,
      base_branch: base,
    } = this.config;
    const {
      id: runId,
      run_attempt: attempt,
      head_sha: head,
      conclusion,
    } = reported;
    const run = await this.gitHub(`repos/${repo}/actions/runs/${runId}`);
    const evidence = [
      "id",
      "workflow_id",
      "event",
      "status",
      "conclusion",
      "run_attempt",
      "head_sha",
    ];
    if (
      evidence.some((key) => run[key] !== reported[key]) ||
      run.repository?.id !== repoId ||
      run.head_repository?.id !== repoId ||
      !text(run.head_branch)
    )
      return "live_run_mismatch";
    const sameHead = run.pull_requests.filter(
      (ref) =>
        positive(ref.number) &&
        ref.head.repo.id === repoId &&
        ref.head.sha === head &&
        ref.head.ref === run.head_branch &&
        ref.base.repo.id === repoId,
    );
    if (sameHead.length && sameHead.every((ref) => ref.base.ref !== base))
      return "base_mismatch";
    const numbers = new Set(
      sameHead.filter((ref) => ref.base.ref === base).map((ref) => ref.number),
    );
    if (numbers.size !== 1) return "no_unique_pull";
    const [number] = numbers;
    const pull = await this.pull(number);
    if (
      pull?.state !== "OPEN" ||
      pull.headRefOid !== head ||
      pull.headRefName !== run.head_branch
    )
      return "stale_pull_head";
    const binding = this.binding(pull, number);
    if (typeof binding === "string") return binding;
    const owner = binding.item.owner_thread_id;
    const result = {
      success: "passed",
      failure: "failed",
      cancelled: "cancelled",
    }[conclusion];
    return this.queue(
      delivery,
      [repo, number, "ci", head, owner, workflow, runId, attempt],
      owner,
      [
        `GitHub CI notice for ${repo} issue #${binding.issue}, PR #${number}, head ${head}.`,
        `CI ${result} for workflow run ${runId}, attempt ${attempt}.`,
        `Source: https://github.com/${repo}/actions/runs/${runId}/attempts/${attempt}.`,
        `Delivery: ${delivery}. Verify the current PR head and CI result through your owning workflow.`,
        "Report a new actionable outcome via the existing owner reporting path. This notice is evidence only.",
      ],
    );
  }

  async lifecycle(delivery, payload) {
    const { action, number, pull_request: reported } = payload;
    if (
      (action !== "opened" && action !== "closed") ||
      !positive(number) ||
      reported?.number !== number
    )
      return "lifecycle_event_ineligible";
    const pull = await this.pull(number);
    if (
      !pull ||
      pull.headRefName !== reported.head?.ref ||
      !matches(sha, pull.headRefOid)
    )
      return "live_pull_mismatch";
    const head = pull.headRefOid;
    if (action === "opened" && pull.state !== "OPEN") return "pull_not_open";
    let outcome = "opened";
    let occurrence = null;
    let commit;
    if (action === "closed") {
      const merged = reported.merged;
      occurrence = pull.closedAt;
      if (
        !text(occurrence) ||
        occurrence !== reported.closed_at ||
        typeof merged !== "boolean" ||
        pull.merged !== merged ||
        pull.state !== (merged ? "MERGED" : "CLOSED")
      )
        return "close_mismatch";
      outcome = merged ? "merged" : "closed without merge";
      commit = merged ? pull.mergeCommit?.oid : undefined;
      if (merged && !matches(sha, commit))
        throw new Error("Merge commit unavailable");
    }
    const binding = this.binding(pull, number, action);
    if (typeof binding === "string") return binding;
    const { issue, item } = binding;
    const repo = this.config.repository;
    const url = `https://github.com/${repo}/pull/${number}`;
    if (
      action === "opened" &&
      item.pr_identifier === `github:${repo}#${number}` &&
      item.current_head_sha === head
    )
      return "already_reconciled";
    if (
      commit &&
      item.closeout?.merge?.pr === url &&
      item.closeout.merge.commit === commit
    )
      return "already_reconciled";
    const coordinator = this.config.coordinator_thread;
    return this.queue(
      delivery,
      [repo, number, outcome, occurrence, coordinator],
      coordinator,
      [
        `GitHub PR lifecycle notice for ${repo} issue #${issue}: PR #${number} ${outcome}, head ${head}.`,
        ...(commit ? [`Merge commit ${commit}.`] : []),
        `Source: ${url}. Delivery: ${delivery}.`,
        "Verify current provider facts and reconcile the existing batch ledger.",
        "Leave outcomes already reconciled through an owner report unchanged. This notice is evidence only.",
      ],
    );
  }

  async queue(delivery, key, target, notice) {
    const identity = JSON.stringify(key);
    const claim = this.database
      .prepare(
        "INSERT OR IGNORE INTO notices (delivery, identity, state) VALUES (?, ?, 'received')",
      )
      .run(delivery, identity);
    if (claim.changes !== 1) {
      const rows = this.database
        .prepare(
          "SELECT delivery, identity, state FROM notices WHERE delivery = ? OR identity = ?",
        )
        .all(delivery, identity);
      const match =
        rows.length === 1 && rows[0].identity === identity ? rows[0] : null;
      if (!match) this.record(delivery, "unknown");
      else
        this.record(
          delivery,
          match.delivery === delivery ? "queue_claim" : "duplicate",
          match.delivery,
        );
      return rows.length > 0 && rows.every((row) => row.state === "queued");
    }
    let queueId = null;
    try {
      const stdout = await this.send(target, notice.join(" "));
      const match =
        /^Queued message ([0-9a-f-]+) for thread ([0-9a-f-]+)\.?\s*$/.exec(
          stdout,
        );
      if (match?.[2] === target && matches(uuid, match[1])) queueId = match[1];
    } catch {
      // The CLI may have submitted the notice before it failed.
    } finally {
      this.database
        .prepare(
          "UPDATE notices SET state = ?, queue_id = ? WHERE delivery = ?",
        )
        .run(queueId ? "queued" : "unresolved", queueId, delivery);
    }
    return queueId !== null;
  }

  async receive(event, signature, delivery, raw) {
    if (!matches(/^sha256=[0-9a-f]{64}$/, signature)) return 403;
    const expected = createHmac("sha256", this.secret).update(raw).digest();
    if (!timingSafeEqual(Buffer.from(signature.slice(7), "hex"), expected))
      return 403;
    const handlers = new Map([
      ["issue_comment", this.review],
      ["workflow_run", this.ci],
      ["pull_request", this.lifecycle],
    ]);
    const handler = handlers.get(event);
    if (!matches(uuid, delivery)) return handler ? 400 : 204;
    let payload;
    try {
      payload = JSON.parse(raw);
    } catch {
      return handler ? 400 : 204;
    }
    if (
      payload?.repository?.id !== this.config.repository_id ||
      payload.repository.full_name !== this.config.repository
    )
      return 204;
    try {
      if (!handler) {
        this.record(delivery, "unsupported_event");
        return 204;
      }
      if (!this.ledger()) {
        this.record(delivery, "inactive_ledger");
        return 204;
      }
      const result = await handler.call(this, delivery, payload);
      if (typeof result === "string") this.record(delivery, result);
      return result === false ? 503 : 202;
    } catch (error) {
      // Keep provider output, credentials, and the signed body out of logs.
      console.error(
        delivery,
        "verification or receipt unavailable",
        error?.code ?? error?.name ?? "Error",
      );
      return 503;
    }
  }
}

export function listener(relay) {
  return createServer(
    { headersTimeout: 5000, requestTimeout: 10000 },
    async (request, response) => {
      if (request.method !== "POST" || request.url !== "/github") {
        response.writeHead(404).end();
        return;
      }
      const declared = request.headers["content-length"];
      if (!matches(/^\d+$/, declared) || Number(declared) === 0) {
        response.writeHead(400).end();
        return;
      }
      const length = Number(declared);
      if (length > maxBody) {
        response.writeHead(413, { Connection: "close" }).end();
        return;
      }
      const chunks = [];
      let size = 0;
      try {
        for await (const chunk of request) {
          size += chunk.length;
          if (size > length) {
            response.writeHead(400).end();
            return;
          }
          chunks.push(chunk);
        }
        if (size !== length) {
          response.writeHead(400).end();
          return;
        }
        const status = await relay.receive(
          request.headers["x-github-event"],
          request.headers["x-hub-signature-256"],
          request.headers["x-github-delivery"],
          Buffer.concat(chunks),
        );
        response.writeHead(status).end();
      } catch {
        if (!response.headersSent) response.writeHead(503);
        response.end();
      }
    },
  );
}

function deliveryOutcome(database, delivery) {
  const unknown = { delivery, stage: "unknown" };
  if (
    !database
      .prepare(
        "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'delivery_outcomes'",
      )
      .get()
  )
    return unknown;
  const record = database
    .prepare(
      "SELECT d.reason, d.receipt, n.state, n.queue_id FROM delivery_outcomes d " +
        "LEFT JOIN notices n ON n.delivery = d.receipt WHERE d.delivery = ?",
    )
    .get(delivery);
  if (!record || record.reason === "unknown") return unknown;
  if (!record.receipt)
    return { delivery, stage: "filtered", reason: record.reason };
  if (!record.state) return unknown;
  const state = record.state === "queued" ? "queued" : "unresolved";
  if (record.reason === "duplicate")
    return {
      delivery,
      stage: "duplicate",
      canonical_delivery: record.receipt,
      canonical_stage: state,
    };
  if (record.reason === "queue_claim")
    return { delivery, stage: state, queue_id: record.queue_id };
  return {
    delivery,
    stage: "filtered",
    reason: record.reason,
    prior_queue: { delivery: record.receipt, stage: state },
  };
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    if (args.length !== 1) {
      throw new Error("--help does not accept additional arguments");
    }
    const usage = new URL(
      "../references/github-push-relay-usage.md",
      import.meta.url,
    );
    const usagePath = fileURLToPath(usage);
    if (!lstatSync(usagePath, { throwIfNoEntry: false })?.isFile()) {
      throw new Error("Relay usage document missing or unreadable");
    }
    process.stdout.write(readFileSync(usage));
    return;
  }
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      ledger: { type: "string" },
      "state-dir": { type: "string" },
      "delivery-id": { type: "string" },
      port: { type: "string", default: "38762" },
      gh: { type: "string", default: "gh" },
      codex: { type: "string", default: "codex" },
    },
  });
  const [action] = positionals;
  if (
    positionals.length !== 1 ||
    !["serve", "status"].includes(action) ||
    !values.ledger ||
    !values["state-dir"]
  )
    throw new Error(
      "A serve or status action, --ledger, and --state-dir are required",
    );
  const delivery = values["delivery-id"];
  if (
    delivery !== undefined &&
    (action !== "status" || !matches(uuid, delivery))
  )
    throw new Error(
      "--delivery-id requires status and a lowercase delivery UUID",
    );
  const port = Number(values.port);
  if (!/^\d+$/.test(values.port) || port < 1 || port > 65535)
    throw new Error("Invalid listener port");
  process.umask(0o077);
  const state = realpathSync(values["state-dir"]);
  const ledger = realpathSync(values.ledger);
  const receipt = path.join(state, "deliveries.sqlite3");
  if (
    ledger === receipt ||
    lstatSync(receipt, { throwIfNoEntry: false })?.isSymbolicLink()
  ) {
    throw new Error("The ledger and receipt database must be separate files");
  }
  const config = validateConfig(readJson(path.join(state, "config.json")));
  const { DatabaseSync } = await import("node:sqlite");
  if (action === "status") {
    const database = new DatabaseSync(receipt, { readOnly: true });
    try {
      const binding = database
        .prepare("SELECT identity FROM binding WHERE id = 1")
        .get()?.identity;
      if (
        binding !==
        JSON.stringify([
          ledger,
          config.repository,
          config.repository_id,
          config.coordinator_thread,
        ])
      ) {
        throw new Error(
          "Receipt state belongs to a different ledger or coordinator",
        );
      }
      if (delivery !== undefined) {
        console.log(JSON.stringify(deliveryOutcome(database, delivery)));
        return;
      }
      for (const row of database
        .prepare("SELECT * FROM notices ORDER BY rowid")
        .all()) {
        console.log(
          JSON.stringify({ ...row, identity: JSON.parse(row.identity) }),
        );
      }
    } finally {
      database.close();
    }
    return;
  }
  const secret = readFileSync(
    path.join(state, "webhook.secret"),
    "utf8",
  ).trim();
  if (Buffer.byteLength(secret) < 32)
    throw new Error(
      "webhook.secret needs at least 32 bytes of high-entropy key material",
    );
  const database = new DatabaseSync(receipt);
  const relay = new Relay({
    config,
    database,
    ledger,
    secret,
    gitHub: async (...args) => {
      const { stdout } = await execute(
        values.gh,
        ["api", "--hostname", "github.com", ...args],
        { timeout: 3000 },
      );
      return JSON.parse(stdout);
    },
    send: async (target, message) => {
      const { stdout } = await execute(
        values.codex,
        ["queue", "--thread", target, "--message", message],
        { timeout: 3000 },
      );
      return stdout;
    },
  });
  if (!relay.ledger())
    throw new Error("Ledger must identify the opted-in local coordinator");
  listener(relay).listen(port, "127.0.0.1", () => {
    console.log(`Listening on 127.0.0.1:${port}/github`);
  });
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href
) {
  try {
    await main();
  } catch (error) {
    console.error("GitHub relay setup failed:", error.message);
    process.exitCode = 1;
  }
}
