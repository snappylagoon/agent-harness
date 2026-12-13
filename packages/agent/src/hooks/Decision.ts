import { z } from "zod";

/** What a gate hook decides. `defer` is no opinion: the next hook, or the normal flow, decides. */
export const HookDecisionKind = {
  Allow: "allow",
  Block: "block",
  Ask: "ask",
  Defer: "defer",
} as const;
export type HookDecisionKind = (typeof HookDecisionKind)[keyof typeof HookDecisionKind];
export const HookDecisionKindSchema = z.enum(HookDecisionKind);

/**
 * The one JSON shape of a decision: an in-process function returns it, a command writes it to stdout, an HTTP hook answers
 * with it. Every field is optional; an empty decision allows.
 *
 * `modified_input` replaces what a tool receives (`pre_tool_use`) or the prompt (`user_prompt_submit`, a string);
 * `modified_output` replaces what enters the context (`post_tool_use`). `additional_context` adds text for the model.
 * `continue: true` at `stop` and `subagent_stop` means do not stop: run another step, with `reason` as the instruction.
 */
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
