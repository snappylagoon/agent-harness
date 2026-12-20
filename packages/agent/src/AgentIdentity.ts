import { z } from "zod";

export const AiAgentIdentitySchema = z
  .strictObject({
    id: z.string().min(1),
    name: z.string().min(1),
  })
  .readonly();
export type AiAgentIdentity = z.infer<typeof AiAgentIdentitySchema>;
