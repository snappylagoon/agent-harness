import { OPERATIONS } from "@agent-harness/core/Authoring";
import { replayHistoryOf, MAX_KEPT_TRIGGER_SHARE } from "../../default/compaction/Budget";
import { aiAgentContextAppended, type AiAgentContext } from "../../records/Context";
import { operationSettings } from "../../records/Settings";
import type { IAiHarnessServices } from "../Services";
import type { AiHarnessSignal } from "../Signals";
import { replaySizes, type CliReplayLimits } from "./Prompt";

/** What the harness is about to replay into a new session of its own. */
export type CliReplayRequest = {
  readonly limits?: CliReplayLimits | undefined;
  readonly maxInputCharacters?: number | undefined;
  /** A resumed native session only needs messages after the last recorded delivery marker. */
  readonly replayFromMessageId?: string | null;
  /** A harness switch or recovery can require a warm handoff even while the general setting is off. */
  readonly force?: boolean;
};

const REPLAY_NODE = "compaction";

function messagesAfter(context: AiAgentContext, marker: string | null | undefined): AiAgentContext {
  if (marker === undefined || marker === null) return context;
  const anchor = context.messages.findIndex((message) => message.id === marker);
  return anchor < 0 ? context : { ...context, messages: context.messages.slice(anchor + 1) } as AiAgentContext;
}

/**
 * History that does not fit a new harness session is compacted with the same pass as the loop's, instead of dropping
 * the oldest messages. It fits: no model call. Stored compact blocks and turn summaries are used again, and what this
 * pass makes is stored, so a later switch of harness does not pay for a turn twice.
 *
 * `request` null: the harness resumes a session that already holds the history. Returns the context to replay.
 */
export async function* compactedForReplay(
  context: AiAgentContext,
  step: IAiHarnessServices,
  request: CliReplayRequest | null,
): AsyncGenerator<AiHarnessSignal, AiAgentContext, undefined> {
  const { emit, hooks } = step;
  if (request === null || (!request.force && !replayHistoryOf(context.settings.operations)) || emit === undefined || hooks === undefined || !operationSettings(context.settings.operations, OPERATIONS["compaction.context"].id).enabled) {
    return context;
  }
  const sizes = replaySizes(context, request.limits, request.maxInputCharacters, request.replayFromMessageId);
  const selected = messagesAfter(context, request.replayFromMessageId);
  if (sizes.sizeOf(selected) <= sizes.limits.trigger) {
    return context;
  }
  if (!step.compactStep) throw new Error("Replay compaction requires the host graph step");
  const { messages } = await step.compactStep(
    selected,
    {
      generator: step.generator,
      prompts: step.prompts ?? null,
      redact: step.redact ?? null,
      ids: step.ids,
      cancellation: step.cancellation,
      compaction: step.compaction ?? null,
      clock: step.clock,
      emit,
      hooks,
    },
    REPLAY_NODE,
    {
      replay: {
        limits: sizes.limits,
        sizeOf: sizes.sizeOf,
        recentCounter: sizes.recentCounter,
        // The newest content stays, up to what the block and the rest of the prompt leave under the trigger.
        recentTokens: (block) => Math.max(1, Math.trunc(sizes.limits.trigger * MAX_KEPT_TRIGGER_SHARE) - block - sizes.fixedTokens),
      },
    },
  );
  if (messages.length === 0) {
    return context;
  }
  yield { signal: "history_compacted", messages: [...messages] };
  return messages.reduce(aiAgentContextAppended, context);
}
