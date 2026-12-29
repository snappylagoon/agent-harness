import { type AiMessage, OPERATIONS, isAiCallError } from "@agent-harness/core";
import { OperationSkipReason, TOOL_RESULT_CHARS } from "@agent-harness/core/Authoring";
import type { AiTurnSummary } from "@agent-harness/core/Authoring";
import { DEFAULT_CONTEXT_TOKENS } from "../default/Defaults";
import { resolveOperation } from "../default/nodes/SideCall";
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
  /** Provider tokens for one local token, from the usage of the running turn. */
  readonly tokenFactor?: number;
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

/** The most characters of one tool result that the summary call reads. */
const MOST_RESULT_CHARS = 16_000;

/**
 * The characters of each tool result the call reads. All results together get about one character for each token of the
 * model's input limit, so the call fits; a result is never cut under the standard size.
 */
async function resultChars(messages: readonly AiMessage[], run: StandaloneRun): Promise<number> {
  const results = messages.reduce((sum, message) => sum + message.content.filter((part) => part.kind === "tool_result").length, 0);
  const id = OPERATIONS["summaries.turn"].id;
  const { address } = resolveOperation(placedOperations(run.operations, id), id, run.main, run.prompts);
  const found = await run.client.capabilities(address);
  const input = isAiCallError(found) ? undefined : found.input;
  const window = input?.maxPromptTokens ?? input?.maxTokens ?? DEFAULT_CONTEXT_TOKENS;
  return Math.max(TOOL_RESULT_CHARS, Math.min(MOST_RESULT_CHARS, Math.floor(window / Math.max(1, results))));
}

/** One `summaries.turn` call: the summary of a turn and, when memory is on, its memories. */
export async function summarizeTurn(request: TurnSummaryRequest, run: StandaloneRun): Promise<ModelCallResult<AiTurnSummary>> {
  const id = OPERATIONS["summaries.turn"].id;
  const toolResultChars = await resultChars(request.messages, run);
  const input: TurnSummaryInput = {
    messages: request.messages.filter((message) => message.role.sent),
    previousSummary: request.previousSummary ?? null,
    memories: memoryRules(request, run),
    extra: { toolResultChars, ...(request.tokenFactor === undefined ? {} : { tokenFactor: request.tokenFactor }) },
  };
  const outcome = await runOperation<TurnSummaryInput, AiTurnSummary>(
    { id, skip: (given) => (given.messages.length === 0 ? OperationSkipReason.NoInput : null) },
    input,
    { ...standaloneOperationContext({ ...run, operations: placedOperations(run.operations, id) }), timeoutMs: SUMMARY_ATTEMPT_TIMEOUT_MS },
  );
  return modelCallResult(outcome);
}
