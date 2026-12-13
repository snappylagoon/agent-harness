import type { z } from "zod";

import type { AiAgentEvent } from "../events/Kinds";
import type { HookEventName } from "./Names";

/** Where an event sits in the catalogue (the groups of the hook model). */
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

/**
 * What a hook may do at an event. `observe` reacts and cannot change the outcome; the three gates decide: `gate_block` may
 * block (or, at `stop`, keep the turn going), `gate_modify` may also change the input or the output, `gate_answer` answers
 * a question the loop would put to a person (the approver).
 */
export const HookCapability = {
  Observe: "observe",
  GateBlock: "gate_block",
  GateModify: "gate_modify",
  GateAnswer: "gate_answer",
} as const;
export type HookCapability = (typeof HookCapability)[keyof typeof HookCapability];

/**
 * Whether the event fires. `emitted`: an emitter already carries it (the bridge fires it). `pending`: a new emitter or
 * deciding point is to be built, one event agent per event. `reserved`: the concept does not exist in this harness, the name
 * is accepted in configuration and never fires.
 */
export const HookStatus = {
  Emitted: "emitted",
  Pending: "pending",
  Reserved: "reserved",
} as const;
export type HookStatus = (typeof HookStatus)[keyof typeof HookStatus];

/** What an event maps from: loop event kinds the bridge reads, and the place a new or session-side emitter goes. */
export type HookSource = {
  /** `AiAgentEventKind` values the bridge projects into this event (empty for a session-side or new one). */
  readonly kinds: readonly string[];
  /** Where the event comes from when it is not (only) a loop event kind: a session service, a node, the host. */
  readonly place: string | null;
};

/** The fields of a payload, snake_case, without the base ones the builder adds. */
export type HookFields = Readonly<Record<string, unknown>>;

/**
 * One event of the catalogue. Each event has its own file under `hooks/events/`, which exports this and the payload schema.
 *
 * `matcherField` is the payload field a hook's `matcher` is matched against (`tool_name` for a tool event, `session_type` for
 * a session one); `null` when the event has no such field, and a hook that names a matcher there is refused. `modifies` names
 * the payload fields a decision's `modified_input` and `modified_output` replace, so a later hook sees the change.
 */
export type HookEventDescriptor = {
  readonly name: HookEventName;
  readonly group: HookGroup;
  readonly capability: HookCapability;
  readonly status: HookStatus;
  readonly source: HookSource;
  readonly matcherField: string | null;
  readonly modifies: { readonly input: string | null; readonly output: string | null };
  readonly schema: z.ZodType;
  /** For an `emitted` event the bridge reads from the loop: the payload fields of `event`, or `null` when it is not one of this event's. */
  readonly fromLoop?: (event: AiAgentEvent) => HookFields | null;
};

/** Whether a capability decides (is not `observe`). */
export function isGateCapability(capability: HookCapability): boolean {
  return capability !== HookCapability.Observe;
}
