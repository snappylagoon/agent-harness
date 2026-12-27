import { isResolvedModel, HarnessId, CODEX_INPUT_CHARACTERS } from "@agent-harness/core";
import type { Session, SessionConfig } from "../records";
import type { SessionEnv } from "./Support";
import type { TurnRequest } from "./TurnRequest";
import { turnSettings } from "./TurnStart";

// Unknown models get a conservative allowance until the harness reports its window.
const UNKNOWN_WINDOW = 8_192;

export function resultAllowance(window: number | null, prompt: number | null, output: number): number {
  const available = window === null ? Infinity : Math.max(0, window - output);
  const input = Math.min(available, prompt ?? Infinity);
  return Math.floor((Number.isFinite(input) ? input : UNKNOWN_WINDOW) * 0.6);
}

export async function resultBudget(
  env: SessionEnv, model: string | null, output: number, runtimeWindow: number | null = null,
): Promise<number> {
  if (env.client && model) {
    try {
      const resolved = await env.client.resolve(model);
      if (isResolvedModel(resolved)) {
        const input = resolved.capabilities.input;
        const window = runtimeWindow === null ? input.maxTokens ?? null : Math.min(runtimeWindow, input.maxTokens ?? Infinity);
        return resultAllowance(window, input.maxPromptTokens ?? null, output);
      }
    } catch {
      // A temporarily unavailable catalogue must not fail the parent's completion.
    }
  }
  return resultAllowance(runtimeWindow, null, output);
}

export type ResultBatchBudget = { readonly tokens: number; readonly maxInputCharacters: number };

export async function queuedResultBudget(
  env: SessionEnv, session: Session, config: SessionConfig, timelineId: string | null, request: TurnRequest, previousId?: string | null,
): Promise<ResultBatchBudget> {
  const settings = await turnSettings(env, session, config, request);
  const tail = previousId ? await env.uow.turns.get(previousId) : timelineId ? (await env.uow.turns.tailOfTimeline(timelineId, 1))[0] : null;
  const model = settings.generation?.text?.model ?? tail?.model ?? null;
  const last = tail && tail.model === model
    ? (await env.uow.usage.contextsOfTurns([tail.id])).findLast(row => row.purpose === "turn")
    : null;
  const harness = request.agent?.harness ?? tail?.harness;
  return {
    tokens: await resultBudget(env, model, settings.generation?.text?.maxOutputTokens ?? 0, last?.windowTokens ?? null),
    maxInputCharacters: harness === HarnessId.Codex ? CODEX_INPUT_CHARACTERS : Infinity,
  };
}
