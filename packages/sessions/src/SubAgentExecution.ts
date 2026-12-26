import { AiGeneratedExtension, latest } from "@agent-harness/agent/records/Messages";
import type { AiAgentResponse } from "@agent-harness/agent/Response";
import {
  SubAgentExecution, SubAgentEffectiveExecution, SubAgentExecutionMetadata, SubAgentExecutionSource, SubAgentSelectionSource,
  fromWire, toWire, type SubAgentExecutionDetails,
} from "@agent-harness/protocol";
import type { SessionTurn } from "./records";
import { reasoningOf } from "./Separators";

const unknown = (): SubAgentExecutionDetails => ({
  requested: { model: null, reasoning: null },
  modelSource: SubAgentSelectionSource.Unknown,
  reasoningSource: SubAgentSelectionSource.Unknown,
  effective: { model: null, reasoning: null, source: SubAgentExecutionSource.Unknown },
});

function encode(details: SubAgentExecutionDetails): string {
  return JSON.stringify(toWire(SubAgentExecution, details));
}

function decode(value: string | undefined): SubAgentExecutionDetails | null {
  if (value === undefined) return null;
  try {
    const parsed = SubAgentExecution.safeParse(JSON.parse(value));
    return parsed.success ? fromWire(SubAgentExecution, parsed.data) as SubAgentExecutionDetails : null;
  } catch {
    return null;
  }
}

function resultOf(value: string | undefined): SubAgentExecutionDetails["effective"] | null {
  if (value === undefined) return null;
  try {
    const parsed = SubAgentEffectiveExecution.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Capture explicit arguments separately from the launcher's inherited/default selections. */
export function subAgentRequestMetadata(input: {
  readonly harness?: string;
  readonly model?: string;
  readonly reasoning?: string;
  readonly inheritedModel: string | null;
  readonly inheritedReasoning: string | null;
}): Record<string, string> {
  const details: SubAgentExecutionDetails = {
    ...unknown(),
    ...(input.harness === undefined ? {} : { harness: input.harness }),
    requested: { model: input.model ?? null, reasoning: input.reasoning ?? null },
    modelSource: input.model !== undefined ? SubAgentSelectionSource.Override : input.inheritedModel !== null ? SubAgentSelectionSource.Inherited : SubAgentSelectionSource.Default,
    reasoningSource: input.reasoning !== undefined ? SubAgentSelectionSource.Override : input.inheritedReasoning !== null ? SubAgentSelectionSource.Inherited : SubAgentSelectionSource.Default,
  };
  return { [SubAgentExecutionMetadata.Request]: encode(details) };
}

/** Read one turn atomically: never combine an old result with a newer pending turn. */
export function subAgentExecutionOf(turn: SessionTurn | null, launch: SessionTurn | null = turn): SubAgentExecutionDetails {
  if (turn === null) return unknown();
  const recorded = decode(launch?.metadata[SubAgentExecutionMetadata.Request]) ?? unknown();
  const request = turn.harness ? { ...recorded, harness: turn.harness } : recorded;
  const result = resultOf(turn.metadata[SubAgentExecutionMetadata.Result]);
  if (result !== null) return { ...request, effective: result };
  const settings = turn.snapshot["settings"];
  return {
    ...request,
    effective: settings === undefined ? unknown().effective : {
      model: turn.model,
      reasoning: reasoningOf(settings),
      source: SubAgentExecutionSource.ResolvedSettings,
    },
  };
}

/** Merge into existing string metadata; a refused request has no resolved context to record. */
export function recordSubAgentResult(turn: SessionTurn, response: AiAgentResponse): void {
  if (response.context === null) return;
  const dispatched = latest(response.context.turn?.messages ?? [], AiGeneratedExtension)?.dispatchedRequest;
  const effective: SubAgentExecutionDetails["effective"] = dispatched != null ? {
    ...dispatched, source: SubAgentExecutionSource.DispatchedRequest,
  } : {
    model: response.context.settings.modelId,
    reasoning: response.context.settings.reasoning ?? null,
    source: SubAgentExecutionSource.ResultContext,
  };
  turn.metadata = { ...turn.metadata, [SubAgentExecutionMetadata.Result]: JSON.stringify(effective) };
}
