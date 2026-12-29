import { compactionLimits, operationSettings } from "@agent-harness/agent";
import { INTERNAL_HARNESS_NAME } from "@agent-harness/agent/Authoring";
import { OPERATIONS, isAiCallError, type AiCaller } from "@agent-harness/core";
import type { Session } from "../records/Session";
import type { SessionEnv } from "./Support";
import { newTurnRequest } from "./TurnRequest";
import { loadRunSettings, turnSettings } from "./TurnStart";

/**
 * The input size over which the session's next model call is compacted, from the settings that apply to it now.
 * Null when compaction is off, another harness owns the context, or the model's limits are not known.
 */
export async function compactionTriggerOf(
  env: SessionEnv,
  session: Session,
  caller: AiCaller,
  lastTurn: { readonly model: string | null; readonly harness: string | null } | undefined,
): Promise<number | null> {
  if (env.client === null) {
    return null;
  }
  try {
    const run = await loadRunSettings(env, session);
    const harness = run.config.harness ?? run.runtime?.harness ?? lastTurn?.harness ?? INTERNAL_HARNESS_NAME;
    const compaction = operationSettings(run.config.operations, OPERATIONS["compaction.context"].id);
    if (harness !== INTERNAL_HARNESS_NAME || !compaction.enabled) {
      return null;
    }
    const text = (await turnSettings(env, session, run.config, newTurnRequest({ caller, message: "" }))).generation?.text;
    const model = text?.model ?? lastTurn?.model;
    if (!model) {
      return null;
    }
    const resolved = await env.client.capabilities(model);
    const settings = await env.client.textSettings(model, text?.maxOutputTokens === undefined ? {} : { maxOutputTokens: text.maxOutputTokens });
    if (isAiCallError(resolved) || isAiCallError(settings)) {
      return null;
    }
    const limits = [resolved.input.maxTokens, resolved.input.maxPromptTokens].filter((value) => value !== undefined && value !== null);
    if (limits.length === 0) {
      return null;
    }
    const { trigger_mode, trigger_ratio, trigger_tokens } = compaction.options;
    return compactionLimits({
      window: Math.min(...limits),
      reply: settings.maxOutputTokens,
      trigger_mode: trigger_mode!,
      trigger_ratio: trigger_ratio!,
      trigger_tokens,
    }).trigger;
  } catch {
    // A model or settings that cannot be read have no trigger to show; the measurement itself still stands.
    return null;
  }
}
