/** What `AiAgent` and its by-hand operations share: small guards over contexts, and the settling and abort announcements of a turn. */

import { type AiCallError, isAiCallError, AiRole, type AiMessage } from "@agent-harness/core";
import type { ModelInput } from "./records/ModelInput";
import { appendMessages } from "./engine/Transcript";
import type { AiGraphStep } from "./engine/Step";
import { AiOutcome } from "./engine/Node";
import { AiCommitError } from "./events/Emitter";
import { AiRefusalStage, AiRequestRefusedEvent, AiTurnEndedEvent } from "./events/Kinds";
import { AiCauseCode, exceptionCause, safeCause, turnCause } from "./records/Cause";
import { aiAgentContextSentMessages } from "./records/Context";
import type { AiAgentContext, AiTurnSpend } from "./records/Context";
import { AiTurnOutcome } from "./records/Outcome";
import type { AiAgentRequest } from "./Request";
import type { AiAgentResponse } from "./Response";
import type { AiSettle } from "./Run";

export function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function userIndexes(messages: readonly AiMessage[]): number[] {
  const users: number[] = [];
  for (const [index, message] of messages.entries()) {
    if (message.role === AiRole.USER) {
      users.push(index);
    }
  }
  return users;
}

export function isCallError(value: unknown): value is AiCallError {
  return isAiCallError(value);
}

export function isResponse(value: ModelInput | AiAgentResponse): value is AiAgentResponse {
  return typeof value === "object" && value !== null && "status" in value && "agent" in value && "createdAt" in value;
}

export function isAgentContext(value: unknown): value is AiAgentContext {
  return typeof value === "object" && value !== null && "turn" in value && "budget" in value && "messages" in value;
}

export function sentMessagesOf(context: AiAgentContext): readonly AiMessage[] {
  // `AiAgentContext.sent_messages()`: what the model would be shown, the records and the hidden attempts left out
  return aiAgentContextSentMessages(context);
}

export async function emitRefused(
  step: AiGraphStep,
  error: AiCallError,
  stage: AiRefusalStage,
  model: string,
  asked: AiAgentRequest | null,
): Promise<void> {
  await step.emit.emit(AiRequestRefusedEvent, {
    error,
    stage,
    modelId: model,
    requestedTools: asked !== null ? asked.tools : null,
    previousId: asked !== null && asked.previous !== null ? asked.previous.id : null,
    metadata: asked !== null ? asked.metadata : {},
  });
}

/** The response again, once the side calls the turn left running are done: their messages on its context, their cost in its spend. */
export function settler(step: AiGraphStep): AiSettle {
  // asked twice, it is the same response: its records are appended once
  const settled: AiAgentResponse[] = [];

  return async (response: AiAgentResponse): Promise<AiAgentResponse> => {
    const first = settled[0];
    if (first !== undefined) {
      return first;
    }
    const outputs = await Promise.allSettled(step.deferred);
    const messages: AiMessage[] = [];
    for (const output of outputs) {
      if (output.status === "rejected") {
        if (output.reason instanceof AiCommitError) {
          // the record cannot be trusted past it, as for a node in the turn
          throw output.reason;
        }
        console.error(`a side call of turn ${step.emit.turnId} failed`, output.reason);
        continue;
      }
      if (output.value.outcome !== AiOutcome.Success) {
        console.warn(
          `a side call of turn ${step.emit.turnId} ended ${output.value.outcome}: ${output.value.error?.message ?? output.value.reason}`,
        );
      }
      messages.push(...output.value.messages);
    }
    let result = response;
    if (response.context !== null && messages.length > 0) {
      const context = await appendMessages(response.context, messages, step);
      result = { ...response, context, spend: context.turn.spend, seq: step.emit.seq };
    }
    settled.push(result);
    return result;
  };
}

/**
 * `turn.ended` `failed` for a turn that is about to throw, to the observers only: it is an observe event, so a commit sink
 * that is the reason for the abort is not asked again. `spend` is what the observers saw the turn use, and `error` stays
 * empty: the reason is the exception, which the run throws.
 */
export async function announceAbort(step: AiGraphStep, spend: AiTurnSpend, error: unknown): Promise<void> {
  try {
    const cause = safeCause(
      () =>
        error instanceof Error && error.name === "AbortError"
          ? turnCause(AiCauseCode.CanceledBySystem, null, { source: "agent.abort" })
          : exceptionCause(error, { where: "agent.run" }),
      { where: "agent.abort" },
    );
    await step.emit.emit(AiTurnEndedEvent, {
      state: AiTurnOutcome.Failed,
      spend,
      reason: `aborted: ${error instanceof Error ? error.name : "Error"}: ${describe(error)}`,
      cause,
    });
  } catch (inner) {
    // the exception that matters is the one being thrown
    console.error(`the abort of turn ${step.emit.turnId} could not be announced`, inner);
  }
}
