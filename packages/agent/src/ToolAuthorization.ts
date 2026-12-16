import { isDeepStrictEqual } from "node:util";
import { Approval } from "./default/nodes/Approval";
import type { AiGraphStep } from "./engine/Step";
import { AiOutcome } from "./engine/Node";
import { appendMessages } from "./engine/Transcript";
import { aiAgentContextCalls } from "./records/Context";
import type { AiAgentContext } from "./records/Context";
import { AiToolCallState } from "./tools/Call";
import { aiToolCallMoved } from "./tools/Call";
import type { AiToolCall } from "./tools/Call";
import type { AiToolCompleted, AiToolFailed } from "./tools/Contract";
import { ended } from "./tools/Execution";
import { AiMessageSchema, AiRole } from "@agent-harness/core";
import { AiToolDispatchedSchema, AiToolErroredSchema, stepMessage } from "./records/Messages";
import { emitEvent } from "./engine/Step";
import { AiToolStartedEvent, AiToolResultEvent } from "./events/Kinds";
import { aiMessagesOpenToolUseIds } from "@agent-harness/core";

export { appendMessages } from "./engine/Transcript";
export { finishHarness } from "./harness/Drive";
export { Approval } from "./default/nodes/Approval";
export { AiPermissionSettingsSchema } from "./tools/Permissions";
export { AiToolAccessSchema } from "./tools/Contract";
export type { AiGraphStep } from "./engine/Step";
export type { AiAgentContext } from "./records/Context";
export { aiAgentContextCalls } from "./records/Context";
export { AiToolCallState } from "./tools/Call";

/** The original active turn owners, never reconstructed from a session id or a permission flag. */
export interface AiPendingToolAuthorization {
  readonly step: AiGraphStep;
  readonly context: AiAgentContext;
  readonly toolUseId: string;
  readonly approval: Approval;
}
export class AiToolAuthorizationRefused extends Error {
  constructor(readonly context: AiAgentContext) { super("The original turn did not authorize the exact pending tool call"); }
}
export interface AiToolAuthorization { readonly context: AiAgentContext; readonly call: AiToolCall }
const decisions = new WeakMap<AiToolAuthorization, { readonly step: AiGraphStep; readonly call: AiToolCall }>();

/** Record an already approved owned effect through the same call-state and journal owners. */
export async function startAuthorizedTool(input: Pick<AiPendingToolAuthorization, "step">, authorized: AiToolAuthorization): Promise<AiAgentContext> {
  const { step } = input, { context } = authorized, decision = decisions.get(authorized);
  const toolUseId = authorized.call.toolUseId;
  const call = aiAgentContextCalls(context).find(one => one.toolUseId === toolUseId);
  if (!decision || decision.step !== step || !call || !isDeepStrictEqual(call, decision.call) || step.cancellation.requested !== null) throw new AiToolAuthorizationRefused(context);
  decisions.delete(authorized);
  const now = step.clock.now(), running = aiToolCallMoved(call, AiToolCallState.Running, { dispatchedAt: now });
  const updated = await appendMessages(context, [stepMessage([AiToolDispatchedSchema.parse({ toolUseId, attempt: call.attempt, at: now })])], step);
  await emitEvent(step, AiToolStartedEvent, { call: running });
  return updated;
}
export async function finishAuthorizedTool(input: Pick<AiPendingToolAuthorization, "step" | "context" | "toolUseId">, outcome: AiToolCompleted | AiToolFailed): Promise<AiAgentContext> {
  const { step, context, toolUseId } = input;
  const call = aiAgentContextCalls(context).find(one => one.toolUseId === toolUseId);
  if (!call || call.state !== AiToolCallState.Running) throw new AiToolAuthorizationRefused(context);
  const done = ended(call, outcome, { resultId: step.ids(), now: step.clock.now() });
  await emitEvent(step, AiToolResultEvent, { call: done, why: null });
  return appendMessages(context, [AiMessageSchema.parse({ id: done.resultMessageId, role: AiRole.TOOL, content: [done.result, ...(outcome.kind === "completed" ? outcome.files : [])] }), ...(done.error ? [stepMessage([AiToolErroredSchema.parse({ toolUseId, error: done.error })])] : [])], step);
}

/** Use the existing approval node and single transcript/journal owner before an out-of-loop owned operation. */
export async function authorizePendingTool(input: AiPendingToolAuthorization): Promise<AiToolAuthorization> {
  const { step, context, approval, toolUseId } = input;
  const pending = aiAgentContextCalls(context).filter(call => call.state === AiToolCallState.Pending);
  const call = pending[0];
  const open = aiMessagesOpenToolUseIds(context.turn.messages);
  if (!(approval instanceof Approval) || pending.length !== 1 || open.length !== 1 || !open.includes(toolUseId) || !call || call.toolUseId !== toolUseId || !step.toolset.specs.has(call.name) || step.emit.turnId !== context.turn.turnId || step.caller?.id !== context.turn.caller?.id || step.cancellation.requested !== null) throw new AiToolAuthorizationRefused(context);
  const originalInput = structuredClone(call.input);
  const decided = await approval.run({ context }, step);
  const updated = await appendMessages(context, decided.messages, step);
  const accepted = aiAgentContextCalls(updated).find(one => one.toolUseId === toolUseId);
  if (decided.outcome !== AiOutcome.Success || step.cancellation.requested !== null || !accepted || ![AiToolCallState.Pending, AiToolCallState.Replied].some(state => state === accepted.state) || !isDeepStrictEqual(accepted.input, originalInput)) throw new AiToolAuthorizationRefused(updated);
  const decision = Object.freeze({ context: updated, call: accepted });
  decisions.set(decision, { step, call: structuredClone(accepted) });
  return decision;
}
