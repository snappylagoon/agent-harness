import { z } from "zod";

export const HookDecisionKind = {
  Allow: "allow",
  Block: "block",
  Ask: "ask",
  Defer: "defer",
} as const;
export type HookDecisionKind = (typeof HookDecisionKind)[keyof typeof HookDecisionKind];
export const HookDecisionKindSchema = z.enum(HookDecisionKind);

export const HookDecisionSchema = z
  .strictObject({
    decision: HookDecisionKindSchema.optional(),
    reason: z.string().optional(),
    modified_input: z.union([z.record(z.string(), z.unknown()), z.string()]).optional(),
    modified_output: z.unknown().optional(),
    additional_context: z.string().optional(),
    continue: z.boolean().optional(),
  })
  .readonly();
export type HookDecision = z.infer<typeof HookDecisionSchema>;
