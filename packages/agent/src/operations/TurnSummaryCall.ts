import { type AiMessage, OPERATIONS } from "@agent-harness/core";
import { OperationSkipReason } from "@agent-harness/core/Authoring";
import type { AiTurnSummary } from "@agent-harness/core/Authoring";
import { operationSettings } from "../records/Settings";
import type { TurnSummaryInput } from "./Chat";
import { modelCallResult } from "./ModelCall";
import type { ModelCallResult } from "./ModelCall";
import { SUMMARY_ATTEMPT_TIMEOUT_MS, resolvePrompt, runOperation } from "./RunOperation";
import { standaloneOperationContext } from "./Standalone";
import type { StandaloneRun } from "./Standalone";
import { placedOperations } from "./Wire";


export type TurnSummaryRequest = {
  /** The messages of the turn. With `previousSummary`, only the steps after it. */
  readonly messages: readonly AiMessage[];
  /** The stored summary of this running turn. */
  readonly previousSummary?: string | null;
  /** Statements already kept: the model does not extract them again. */
  readonly known?: readonly string[];
  /** false: ask for the summary only, also when memory is on (the after-turn job still runs). */
  readonly extractMemories?: boolean;
};

function memoryRules(request: TurnSummaryRequest, run: StandaloneRun): TurnSummaryInput["memories"] {
  const id = OPERATIONS["memory.extract"].id;
  const effective = operationSettings(run.operations, id);
  if (!effective.enabled || request.extractMemories === false) {
    return null;
  }
  const prompt = resolvePrompt(id, effective.prompt, run.prompts);
  const options = effective.options as Record<string, unknown>;
  return {
    ...options,
    known: request.known ?? [],
    ...(prompt.text === undefined ? {} : { prompt: prompt.text }),
    ...(prompt.guidance === undefined || options["guidance"] !== undefined ? {} : { guidance: prompt.guidance }),
  };
}

/** One `summaries.turn` call: the summary of a turn and, when memory is on, its memories. */
export async function summarizeTurn(request: TurnSummaryRequest, run: StandaloneRun): Promise<ModelCallResult<AiTurnSummary>> {
  const id = OPERATIONS["summaries.turn"].id;
  const input: TurnSummaryInput = {
    messages: request.messages.filter((message) => message.role.sent),
    previousSummary: request.previousSummary ?? null,
    memories: memoryRules(request, run),
  };
  const outcome = await runOperation<TurnSummaryInput, AiTurnSummary>(
    { id, skip: (given) => (given.messages.length === 0 ? OperationSkipReason.NoInput : null) },
    input,
    { ...standaloneOperationContext({ ...run, operations: placedOperations(run.operations, id) }), timeoutMs: SUMMARY_ATTEMPT_TIMEOUT_MS },
  );
  return modelCallResult(outcome);
}
