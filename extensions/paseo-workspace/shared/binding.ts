import { z } from "zod";

const identifier = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[\w.-]+$/, "Use the exact Paseo ID.");

export const binding = z.strictObject({
  serverId: identifier,
  agentId: identifier,
});

export type Binding = z.infer<typeof binding>;
