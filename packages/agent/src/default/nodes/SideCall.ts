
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

export type SideCallWho = { readonly operation: string; readonly node: string; readonly required: boolean };

export type SideSpec = {
  readonly id: OperationId;
  readonly prompt: AiPrompt | string | undefined;
  readonly options: Readonly<Record<string, unknown>>;
  readonly knobs: Readonly<Record<string, unknown>>;
  readonly cap: number | null;
};

function isGuidanceOnly(prompt: unknown): prompt is { readonly guidance: string } {
  return typeof prompt === "object" && prompt !== null && "guidance" in prompt && !("template" in prompt);
}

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

export function sideOptions(
  step: AiGraphStep,
  caller: AiCaller | null,
  stop: Promise<string>,
  spec: SideSpec,
) {
  return { client: step.generator, caller, stop, redact: step.redact, prompt: spec.prompt };
}
