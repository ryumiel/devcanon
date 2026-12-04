import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { issueNumber, repositorySlug } from "./settings.ts";

const row = z.object({
  issue: issueNumber,
  role: z.string(),
  session: z.string(),
  workspace: z.string(),
  checkout: z.string(),
  branch: z.string().nullable(),
  head: z.string(),
  key: z.string(),
  status: z.enum(["eligible", "held", "complete"]),
  reason: z.string(),
  // Session, checkout, branch and workspace state are reported independently.
  outcomes: z.array(z.string()),
});
export type CleanupRow = z.infer<typeof row>;
const scope = z.strictObject({
  repository: repositorySlug,
  issue: issueNumber.optional(),
});
const selection = z.string().uuid();
export const cleanupPreview = defineRpc({
  name: "cleanup.preview",
  input: scope,
  output: z.object({ rows: z.array(row) }),
});
export const cleanupExecute = defineRpc({
  name: "cleanup.execute",
  input: scope.extend({
    confirmed: z.literal(true),
    selections: z.array(selection).min(1).max(100),
  }),
  output: z.object({ rows: z.array(row) }),
});
