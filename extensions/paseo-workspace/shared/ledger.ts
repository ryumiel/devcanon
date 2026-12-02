import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { binding } from "./binding.ts";
import { issueNumber, repositorySlug } from "./settings.ts";

export const waitReason = z.enum([
  "owner_result",
  "external_event",
  "user_confirmation",
]);

const item = z.object({
  number: issueNumber,
  title: z.string().optional(),
  state: z.enum(["OPEN", "CLOSED"]).optional(),
  wait: waitReason.optional(),
  detail: z.string().optional(),
  predecessor: issueNumber.optional(),
  next: z.string().optional(),
  actor: z.string().optional(),
  scope: z.string().optional(),
  ownerThreadId: z.string().optional(),
  ownerHostId: z.string().optional(),
  handoff: z.string().optional(),
  historicalNativeQuestion: z
    .object({ session: binding, requestId: z.string(), questionId: z.string() })
    .optional(),
  decision: z
    .object({
      id: z.string(),
      requestedBy: z.string(),
      question: z.string(),
      session: binding,
      nativeQuestion: z
        .object({ requestId: z.string(), questionId: z.string() })
        .optional(),
      observedAt: z.string(),
      expiresAt: z.string(),
    })
    .optional(),
  evidence: z.array(
    z.object({ label: z.string(), url: z.string().optional() }),
  ),
});

const snapshot = z.object({
  status: z.enum(["ready", "unavailable", "unconfigured"]),
  observedAt: z.string(),
  modifiedAt: z.string().optional(),
  items: z.array(item),
});

export type LedgerItem = z.infer<typeof item>;
export type LedgerSnapshot = z.infer<typeof snapshot>;
export const projectLedger = defineRpc({
  name: "project.ledger",
  input: z.strictObject({ repository: repositorySlug }),
  output: snapshot,
});
