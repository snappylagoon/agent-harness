import { z } from "zod";

import type { AiToolCall } from "../tools/Call";

/**
 * What the payloads of the tool events share: the call as three snake_case fields. An event file imports the shape for its
 * schema and the function for its projection, so every tool event names the call the same way.
 */
export const TOOL_CALL_SHAPE = {
  tool_name: z.string().min(1),
  tool_use_id: z.string().min(1),
  tool_input: z.record(z.string(), z.unknown()),
};

/** The tool call's three fields (`tool_name`, `tool_use_id`, `tool_input`). */
export function toolCallFields(call: AiToolCall): { tool_name: string; tool_use_id: string; tool_input: Record<string, unknown> } {
  return { tool_name: call.name, tool_use_id: call.toolUseId, tool_input: { ...call.input } };
}

/** The same, or `null` for each when the event is not about a call (an ask the loop raises itself). */
export function optionalToolCallFields(
  call: AiToolCall | null,
): { tool_name: string | null; tool_use_id: string | null; tool_input: Record<string, unknown> | null } {
  return call === null ? { tool_name: null, tool_use_id: null, tool_input: null } : toolCallFields(call);
}

/** The nullable form of `TOOL_CALL_SHAPE`, for the events whose call is optional. */
export const OPTIONAL_TOOL_CALL_SHAPE = {
  tool_name: z.string().min(1).nullable(),
  tool_use_id: z.string().min(1).nullable(),
  tool_input: z.record(z.string(), z.unknown()).nullable(),
};

/** Which of the two ways a person is asked a permission raised the event: a `permission.*` ask, or a call held for approval. */
export const HookApprovalVia = { Permission: "permission", ToolApproval: "tool_approval" } as const;
export type HookApprovalVia = (typeof HookApprovalVia)[keyof typeof HookApprovalVia];
export const HookApprovalViaSchema = z.enum(HookApprovalVia);
