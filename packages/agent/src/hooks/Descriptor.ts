import type { z } from "zod";

import type { AiAgentEvent } from "../events/Kinds";
import type { HookEventName } from "./Names";

export const HookGroup = {
  Session: "session",
  PromptAndTurn: "prompt_and_turn",
  ToolCalls: "tool_calls",
  SubagentsAndTasks: "subagents_and_tasks",
  ContextAndMemory: "context_and_memory",
  Models: "models",
  Environment: "environment",
  UserInteraction: "user_interaction",
} as const;
export type HookGroup = (typeof HookGroup)[keyof typeof HookGroup];

export const HookCapability = {
  Observe: "observe",
  GateBlock: "gate_block",
  GateModify: "gate_modify",
  GateAnswer: "gate_answer",
} as const;
export type HookCapability = (typeof HookCapability)[keyof typeof HookCapability];

export const HookStatus = {
  Emitted: "emitted",
  Pending: "pending",
  Reserved: "reserved",
} as const;
export type HookStatus = (typeof HookStatus)[keyof typeof HookStatus];

export type HookSource = {
  readonly kinds: readonly string[];
  readonly place: string | null;
};

export type HookFields = Readonly<Record<string, unknown>>;

export type HookEventDescriptor = {
  readonly name: HookEventName;
  readonly group: HookGroup;
  readonly capability: HookCapability;
  readonly status: HookStatus;
  readonly source: HookSource;
  readonly matcherField: string | null;
  readonly modifies: { readonly input: string | null; readonly output: string | null };
  readonly schema: z.ZodType;
  readonly fromLoop?: (event: AiAgentEvent) => HookFields | null;
};

export function isGateCapability(capability: HookCapability): boolean {
  return capability !== HookCapability.Observe;
}
