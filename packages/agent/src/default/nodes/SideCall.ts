/**
 * What every side call of the agent assembles the same way (a node of `Operations.ts`, the permission check, `Agent.operation`):
 * the model and prompt it runs with, the turn's allowance for side calls, and the options every operation is given. One place, so a node cannot drift from the others.
 */

import { type AiCaller, type AiCallError, ENDPOINT_KINDS, type OperationId, AiErrorCode, type AiPrompt } from "@agent-harness/core";
import { AiCallErrorKind } from "@agent-harness/core/Errors";
import { aiCallError } from "@agent-harness/core/generation/index";
import { selectionKnobs } from "@agent-harness/core/generation/Selection";
import type { AiTextSelection } from "@agent-harness/core/generation/Selection";
import type { AiGraphStep } from "../../engine/Step";
import { withSourcePrompt } from "../../prompts/Source";
import type { IPromptSource } from "../../prompts/Source";
import { aiTurnSpendOperationsTokens } from "../../records/Context";
import type { AiAgentContext } from "../../records/Context";
import { DEFAULT_EXECUTORS, executorModelFor, operationSettings } from "../../records/Settings";
import type { ExecutorSettings, OperationsSettings } from "../../records/Settings";

/** Which operation a side call is, as its events name it: the table's id (`title.generate`). */
export type SideCallWho = { readonly operation: string; readonly node: string; readonly required: boolean };

/**
 * One operation as a side call runs it: the knobs of its first chat executor's `request` (only what was set: the operation
 * applies the table's defaults itself), its prompt, and its typed `options` (the table's defaults under the layers').
 */
export type SideSpec = {
  readonly id: OperationId;
  readonly prompt: AiPrompt | string | undefined;
  readonly options: Readonly<Record<string, unknown>>;
  readonly knobs: Readonly<Record<string, unknown>>;
  /** The operation's own side-call allowance (`budget.max_tokens`), when set: the turn's tokens spent on side calls may not pass it. */
  readonly cap: number | null;
};

/** Whether a prompt setting is only guidance (background for the call), not the operation's own text. */
function isGuidanceOnly(prompt: unknown): prompt is { readonly guidance: string } {
  return typeof prompt === "object" && prompt !== null && "guidance" in prompt && !("template" in prompt);
}

/**
 * The settings of operation `id` and the address it runs on. The prompt is the setting's own text, else the one the table
 * names for `id` in `prompts` (the permission check reads `decide`'s), else the built-in; a prompt setting that is only
 * `guidance` is the `guidance` option. The model is the first chat executor's (`inherit`: the operations' model, then the
 * main one).
 */
export function resolveOperation(
  operations: OperationsSettings | undefined,
  id: OperationId,
  main: string,
  prompts: IPromptSource | null | undefined,
): { readonly spec: SideSpec; readonly address: string } {
  const effective = operationSettings(operations, id);
  const executor: ExecutorSettings =
    effective.executors.find((one) => one.endpoint === ENDPOINT_KINDS.Chat) ?? (DEFAULT_EXECUTORS[0] as ExecutorSettings);
  const request = "request" in executor && executor.request !== undefined ? executor.request : {};
  const guided = isGuidanceOnly(effective.prompt);
  const options: Record<string, unknown> = { ...(effective.options as Record<string, unknown>) };
  if (guided && options["guidance"] === undefined) {
    options["guidance"] = effective.prompt.guidance;
  }
  const own = guided ? undefined : (effective.prompt as AiPrompt | string | undefined);
  const knobs = selectionKnobs({ ...request, kind: "text" } as AiTextSelection);
  return { spec: withSourcePrompt({ id, prompt: own, options, knobs, cap: effective.budget?.max_tokens ?? null }, prompts, id), address: executorModelFor(operations, executor, main) };
}

/**
 * The turn's allowance for side calls (`maxOperationTokens`) when it is used up: the node does not call. `also` is what side
 * calls have spent since the context was made (a batch's checks), counted with what the context holds.
 */
export function capSpent(context: AiAgentContext, also = 0, own: number | null = null): AiCallError | null {
  const turnCap = context.budget.maxOperationTokens;
  const cap = turnCap === null ? own : own === null ? turnCap : Math.min(turnCap, own);
  const used = aiTurnSpendOperationsTokens(context.turn.spend) + also;
  if (cap === null || used < cap) {
    return null;
  }
  return aiCallError({
    kind: AiCallErrorKind.Request,
    code: AiErrorCode.BudgetSpent,
    message: `the side calls used ${used} of ${cap} tokens this turn`,
    retryable: false,
  });
}

/** What every operation is called with, from the step: the client, who it is for, what stops it, the redactor, the prompt. */
export function sideOptions(
  step: AiGraphStep,
  caller: AiCaller | null,
  stop: Promise<string>,
  spec: SideSpec,
) {
  return { client: step.generator, caller, stop, redact: step.redact, prompt: spec.prompt };
}
