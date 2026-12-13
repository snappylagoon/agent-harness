import { z } from "zod";

/**
 * `AiAgentIdentity`: who is running. Every node, event and response carries it.
 *
 * Its own module beside `Agent.ts`, not in it, because the values below `AiAgent` (the events, the node input, the
 * response) name it, and `AiAgent` imports all of them. It imports nothing from `agent/`, so any layer may use it.
 *
 * The agent's `id` comes from whoever defines it (the platform's agent row, never written here) and `name` is what a
 * person reads. An ad-hoc agent takes `newId()`.
 */
export const AiAgentIdentitySchema = z
  .strictObject({
    id: z.string().min(1),
    name: z.string().min(1),
  })
  .readonly();
export type AiAgentIdentity = z.infer<typeof AiAgentIdentitySchema>;
