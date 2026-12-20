import { z } from "zod";

import type { AiToolCall } from "../tools/Call";

export const TOOL_CALL_SHAPE = {
  tool_name: z.string().min(1),
  tool_use_id: z.string().min(1),
  tool_input: z.record(z.string(), z.unknown()),
};

export function toolCallFields(call: AiToolCall): { tool_name: string; tool_use_id: string; tool_input: Record<string, unknown> } {
  return { tool_name: call.name, tool_use_id: call.toolUseId, tool_input: { ...call.input } };
}

export function optionalToolCallFields(
  call: AiToolCall | null,
): { tool_name: string | null; tool_use_id: string | null; tool_input: Record<string, unknown> | null } {
  return call === null ? { tool_name: null, tool_use_id: null, tool_input: null } : toolCallFields(call);
}

export const OPTIONAL_TOOL_CALL_SHAPE = {
  tool_name: z.string().min(1).nullable(),
  tool_use_id: z.string().min(1).nullable(),
  tool_input: z.record(z.string(), z.unknown()).nullable(),
};

export const HookApprovalVia = { Permission: "permission", ToolApproval: "tool_approval" } as const;
export type HookApprovalVia = (typeof HookApprovalVia)[keyof typeof HookApprovalVia];
export const HookApprovalViaSchema = z.enum(HookApprovalVia);
