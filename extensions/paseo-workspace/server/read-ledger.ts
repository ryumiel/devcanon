import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { basename, isAbsolute, sep } from "node:path";
import { z } from "zod";
import { binding } from "../shared/binding.ts";
import {
  type LedgerItem,
  type LedgerSnapshot,
  waitReason,
} from "../shared/ledger.ts";
import {
  githubUrl,
  ledgerPath,
  type Project,
  repositorySlug,
} from "../shared/settings.ts";

// The coordination ledger is extensible. Read only fields used by this screen.
// Never include the raw record, action bindings, relay configuration or pending effects in an RPC.
const field = z.string().trim().min(1).max(4096);
const nativeId = z
  .string()
  .min(1)
  .max(256)
  .refine((id) => id === id.trim());
const request = z.object({
  id: field,
  status: z.enum(["pending", "resolved"]),
  native_question: z
    .strictObject({ request_id: nativeId, question_id: nativeId })
    .optional(),
  requested_by: field,
  question: field,
  session: binding,
  observed_at: z.iso.datetime({ offset: true }),
  expires_at: z.iso.datetime({ offset: true }),
});
function decisionFacts(
  value: unknown,
  waitingForConfirmation: boolean,
): Pick<LedgerItem, "decision" | "historicalNativeQuestion"> {
  const parsed = request.safeParse(value);
  if (!parsed.success) return {};
  const {
    id,
    requested_by,
    question,
    session,
    observed_at,
    expires_at,
    native_question,
    status,
  } = parsed.data;
  const now = Date.now();
  if (
    Date.parse(observed_at) > now ||
    Date.parse(expires_at) <= Date.parse(observed_at)
  )
    return {};
  const ref = native_question && {
    requestId: native_question.request_id,
    questionId: native_question.question_id,
  };
  if (
    status !== "pending" ||
    !waitingForConfirmation ||
    Date.parse(expires_at) <= now
  ) {
    // A retired reference can prevent misattribution. It grants no read or route.
    return ref ? { historicalNativeQuestion: { session, ...ref } } : {};
  }
  return {
    decision: {
      id,
      requestedBy: requested_by,
      question,
      session,
      observedAt: observed_at,
      expiresAt: expires_at,
      ...(ref && { nativeQuestion: ref }),
    },
  };
}

const envelope = z.object({
  repository: repositorySlug,
  controller: z.object({ thread_id: field, host: field }),
  items: z.array(z.looseObject({ source_issue_identifier: field })).max(4096),
});
type Row = z.infer<typeof envelope>["items"][number];

const maxBytes = 1024 * 1024;
const commit = /^[0-9a-f]{40}$/i;

function text(value: unknown) {
  const parsed = field.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

function identifierNumber(value: unknown, repository: string) {
  const prefix = `github:${repository}#`;
  if (typeof value !== "string" || !value.toLowerCase().startsWith(prefix))
    return undefined;
  const suffix = value.slice(prefix.length);
  const number = Number(suffix);
  return /^[1-9]\d*$/.test(suffix) && Number.isSafeInteger(number)
    ? number
    : undefined;
}

function pullNumber(url: unknown, base: string) {
  const prefix = `${base}/pull/`;
  if (typeof url !== "string" || !url.toLowerCase().startsWith(prefix))
    return undefined;
  const suffix = url.slice(prefix.length);
  return /^[1-9]\d*$/.test(suffix) && Number.isSafeInteger(Number(suffix))
    ? Number(suffix)
    : undefined;
}

function projectItem(
  row: Row,
  repository: string,
  number: number,
  registered: Set<number>,
  present: Set<number>,
  scope: LedgerScope,
): LedgerItem {
  const base = githubUrl(repository);
  const wait =
    row.wait_reason == null ? undefined : waitReason.parse(row.wait_reason);
  const state =
    row.source_state == null
      ? undefined
      : z.enum(["OPEN", "CLOSED"]).parse(row.source_state);
  const evidence: LedgerItem["evidence"] = [];
  const prId = identifierNumber(row.pr_identifier, repository);
  const prFromUrl = pullNumber(row.pr_url, base);
  const closeoutMerge = z
    .object({ merge: z.unknown().optional() })
    .safeParse(row.closeout);
  const hasMerge = closeoutMerge.success && closeoutMerge.data.merge != null;
  const merge = z
    .object({
      merge: z.object({ pr: z.string(), commit: z.string().regex(commit) }),
    })
    .safeParse(row.closeout);
  const closeoutPr = merge.success
    ? pullNumber(merge.data.merge.pr, base)
    : undefined;
  const numbers = [
    prId,
    prFromUrl,
    ...(scope === "cleanup" ? [closeoutPr] : []),
  ].filter((n) => n !== undefined);
  const conflict =
    (row.pr_identifier != null && !prId) ||
    (row.pr_url != null && !prFromUrl) ||
    (scope === "cleanup" && hasMerge && !closeoutPr) ||
    new Set(numbers).size > 1;
  const pr = conflict ? undefined : numbers[0];
  if (scope === "cleanup" && conflict)
    evidence.push({ label: "Ledger PR records are invalid or disagree" });
  if (pr)
    evidence.push({ label: `Pull request #${pr}`, url: `${base}/pull/${pr}` });
  if (
    scope === "cleanup" &&
    row.merge_evidence != null &&
    (!text(row.merge_evidence)?.match(commit) ||
      (merge.success &&
        text(row.merge_evidence)?.toLowerCase() !==
          merge.data.merge.commit.toLowerCase()))
  )
    evidence.push({ label: "Ledger merge records disagree" });
  const merged =
    text(row.merge_evidence) ??
    (pr && merge.success && pullNumber(merge.data.merge.pr, base) === pr
      ? merge.data.merge.commit
      : undefined);
  if (merged && commit.test(merged))
    evidence.push({
      label: `Merge commit ${merged.slice(0, 8)}`,
      url: `${base}/commit/${merged}`,
    });
  const head = text(row.current_head_sha ?? row.head_oid)?.toLowerCase();
  const conflictingHeads =
    row.current_head_sha != null &&
    row.head_oid != null &&
    text(row.current_head_sha)?.toLowerCase() !==
      text(row.head_oid)?.toLowerCase();
  const invalidHead =
    scope === "cleanup" &&
    [row.current_head_sha, row.head_oid].some(
      (value) => value != null && !commit.test(text(value) ?? ""),
    );
  if (conflictingHeads || invalidHead)
    evidence.push({ label: "Ledger head records disagree" });
  else if (head && commit.test(head))
    evidence.push({
      label: `Recorded head ${head.slice(0, 8)}`,
      url: `${base}/commit/${head}`,
    });
  if (Array.isArray(row.evidence)) {
    for (const reference of row.evidence.slice(0, 24)) {
      const label = text(reference);
      if (label) evidence.push({ label }); // A local evidence reference grants no file access.
    }
  }
  const handoffUrl = text(row.handoff);
  const issue = githubUrl(repository, number);
  const handoff =
    handoffUrl?.toLowerCase().startsWith(issue + "#") &&
    /^#issuecomment-[1-9]\d*$/.test(handoffUrl.slice(issue.length))
      ? handoffUrl
      : undefined;
  const dependency = z
    .object({
      kind: z.literal("pr_merge"),
      predecessor: z.string(),
      pr: z.string(),
    })
    .safeParse(row.wait_detail);
  const referenced =
    wait === "external_event" &&
    dependency.success &&
    pullNumber(dependency.data.pr, base)
      ? identifierNumber(dependency.data.predecessor, repository)
      : undefined;
  const predecessor =
    referenced &&
    referenced !== number &&
    registered.has(referenced) &&
    present.has(referenced)
      ? referenced
      : undefined;
  return {
    number,
    title: text(row.source_issue_title),
    state,
    wait,
    evidence,
    predecessor,
    handoff,
    ...decisionFacts(
      row.decision_request,
      state !== "CLOSED" && wait === "user_confirmation",
    ),
    detail: text(row.wait_detail) ?? text(row.blocker),
    actor: text(row.next_actor),
    next: text(row.next_action),
    scope: text(row.accepted_scope),
    ownerThreadId: text(row.owner_thread_id),
    ownerHostId: text(row.owner_host_id),
  };
}

type LedgerScope = "dashboard" | "cleanup";

function projectDocument(data: unknown, project: Project, scope: LedgerScope) {
  const ledger = envelope.parse(data);
  if (ledger.repository !== project.repository)
    throw Error("Repository mismatch");
  const rows = new Map<number, Row>();
  for (const row of ledger.items) {
    const number = identifierNumber(
      row.source_issue_identifier,
      project.repository,
    );
    if (
      !number ||
      rows.has(number) ||
      (row.repo != null &&
        text(row.repo)?.toLowerCase() !== project.repository) ||
      (row.number != null && row.number !== number) ||
      (row.source_provider != null && row.source_provider !== "github")
    )
      throw Error("Conflicting issue identity");
    rows.set(number, row);
  }
  const present = new Set(rows.keys());
  const registered = new Set(project.issues.map((issue) => issue.number));
  const numbers = scope === "cleanup" ? present : registered;
  const items = Array.from(numbers).flatMap((number) => {
    const row = rows.get(number);
    return row
      ? [
          projectItem(
            row,
            project.repository,
            number,
            registered,
            present,
            scope,
          ),
        ]
      : [];
  });
  return {
    items,
    ...(scope === "cleanup" ? { controller: ledger.controller } : {}),
  };
}

export async function readProjectLedger(
  project?: Project,
  scope: LedgerScope = "dashboard",
): Promise<
  LedgerSnapshot & { controller?: { host: string; thread_id: string } }
> {
  const observedAt = new Date().toISOString();
  if (!project?.ledgerPath)
    return { status: "unconfigured", observedAt, items: [] };
  try {
    const file = ledgerPath.parse(project.ledgerPath);
    if (
      !isAbsolute(file) ||
      basename(file) !== "ledger.json" ||
      !file.split(sep).includes(".ephemeral") ||
      (await realpath(file)) !== file
    )
      throw Error("Use a canonical ledger path");
    const before = await lstat(file);
    if (!before.isFile() || before.size > maxBytes)
      throw Error("Unsupported ledger");
    const handle = await open(
      file,
      constants.O_RDONLY |
        (constants.O_NOFOLLOW ?? 0) |
        (constants.O_NONBLOCK ?? 0),
    );
    try {
      const start = await handle.stat();
      if (
        !start.isFile() ||
        start.size > maxBytes ||
        start.dev !== before.dev ||
        start.ino !== before.ino
      )
        throw Error("Ledger changed");
      // Read a bounded snapshot even if another process appends during the read.
      const bytes = Buffer.alloc(start.size + 1);
      let length = 0;
      while (length < bytes.length) {
        const { bytesRead } = await handle.read(
          bytes,
          length,
          bytes.length - length,
          length,
        );
        if (!bytesRead) break;
        length += bytesRead;
      }
      const end = await lstat(file);
      if (
        length !== start.size ||
        end.ino !== start.ino ||
        end.dev !== start.dev ||
        end.ctimeMs !== start.ctimeMs ||
        (await realpath(file)) !== file
      )
        throw Error("Ledger changed");
      const projection = projectDocument(
        JSON.parse(bytes.toString("utf8", 0, length).replace(/^\uFEFF/, "")),
        project,
        scope,
      );
      return {
        status: "ready",
        observedAt,
        modifiedAt: start.mtime.toISOString(),
        ...projection,
      };
    } finally {
      await handle.close();
    }
  } catch {
    return { status: "unavailable", observedAt, items: [] };
  }
}
