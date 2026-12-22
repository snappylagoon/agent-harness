import { APPLY_CHECKPOINTS, OPERATIONS, aiMessageExtensions, type AiMessage, type ApplyCheckpoints } from "@agent-harness/core";
import { AiNode, AiNodeOutput, AiOutcome } from "../../engine/Node";
import type { AiNodeInput } from "../../engine/Node";
import type { AiGraphStep } from "../../engine/Step";
import { shrinkOldToolOutputs } from "../../engine/Shrink";
import { HookEvent } from "../../hooks/Names";
import type { AiCheckpoint } from "../../records/Checkpoint";
import { aiAgentContextAppended, aiAgentContextSentMessages, aiAgentContextSummaries } from "../../records/Context";
import type { AiAgentContext } from "../../records/Context";
import {
  AiContextCompactedSchema,
  AiGeneratedExtension,
  AiSummaryFailedExtension,
  hiddenIds,
  stepMessage,
} from "../../records/Messages";
import { KEEP_RECENT_BATCHES } from "../Defaults";
import { CHECKPOINT_DECISION, shouldApplyCheckpoint } from "./CompactPolicy";
import { AiRead, messagesRead } from "./Read";
import { capSpent, resolveOperation } from "./SideCall";
import { Summarize } from "./Summarize";

/** The stages of one compaction pass. `Measuring` is the start; the other states say what the pass found. */
export const CompactState = {
  Measuring: "measuring",
  UnderThreshold: "under_threshold",
  StillOver: "still_over",
  CheckpointReady: "checkpoint_ready",
  Gap: "gap",
  SummarizerFailed: "summarizer_failed",
  Done: "done",
} as const;
export type CompactState = (typeof CompactState)[keyof typeof CompactState];

export const CompactEvent = {
  SizeUnder: "size_under",
  SizeOver: "size_over",
  CheckpointApplied: "checkpoint_applied",
  Pruned: "pruned",
  NothingToApply: "nothing_to_apply",
  SummarizerOk: "summarizer_ok",
  SummarizerError: "summarizer_error",
  NothingToSummarise: "nothing_to_summarise",
  CadenceDue: "cadence_due",
  CadenceEmpty: "cadence_empty",
} as const;
export type CompactEvent = (typeof CompactEvent)[keyof typeof CompactEvent];

const S = CompactState;
const E = CompactEvent;

/**
 * Transition table (an event not listed for a state leaves it unchanged: a stale event):
 *
 * | state            | event                                  | next             |
 * |------------------|----------------------------------------|------------------|
 * | measuring        | size_under                             | under_threshold  |
 * | measuring        | size_over                              | still_over       |
 * | measuring        | cadence_due (under threshold, policy)  | still_over       |
 * | still_over       | checkpoint_applied / pruned            | checkpoint_ready |
 * | still_over       | nothing_to_apply                       | gap              |
 * | still_over       | cadence_empty (cadence: no call, no prune) | done         |
 * | checkpoint_ready | size_under                             | done             |
 * | checkpoint_ready | size_over                              | still_over       |
 * | gap              | summarizer_ok / nothing_to_summarise   | done             |
 * | gap              | summarizer_error                       | summarizer_failed|
 */
export function nextCompactState(state: CompactState, event: CompactEvent): CompactState {
  switch (state) {
    case S.Measuring:
      return event === E.SizeUnder ? S.UnderThreshold : event === E.SizeOver || event === E.CadenceDue ? S.StillOver : state;
    case S.StillOver:
      if (event === E.CadenceEmpty) {
        return S.Done;
      }
      return event === E.CheckpointApplied || event === E.Pruned ? S.CheckpointReady : event === E.NothingToApply ? S.Gap : state;
    case S.CheckpointReady:
      return event === E.SizeUnder ? S.Done : event === E.SizeOver ? S.StillOver : state;
    case S.Gap:
      if (event === E.SummarizerOk || event === E.NothingToSummarise) {
        return S.Done;
      }
      return event === E.SummarizerError ? S.SummarizerFailed : state;
    case S.UnderThreshold:
    case S.SummarizerFailed:
    case S.Done:
      return state;
    default:
      return state satisfies never;
  }
}

type RecordFields = {
  readonly activeSummaryId?: string;
  readonly covers?: readonly string[];
  readonly shrunkToolUseIds?: readonly string[];
  readonly dedupedSkills?: boolean;
};

export type CompactOptions = NonNullable<ConstructorParameters<typeof Summarize>[0]> & {
  /** Stage 2: cut old tool results and drop repeated skill payloads before a summary is made. Default off. */
  readonly pruneToolOutputs?: boolean;
  /** Stage 1 may bind a stored checkpoint (at turn start, or when the window is at risk). Default on. */
  readonly bindCheckpoints?: boolean;
  /** When a ready checkpoint is bound: on_threshold (only over the threshold) or on_cadence (also under it, at turn start). Default on_threshold. */
  readonly applyCheckpoints?: ApplyCheckpoints;
};

/**
 * Compaction in stages: size check, then bind a ready checkpoint (no call), then a deterministic shrink, then the
 * summarizer for the gap. The summarizer is `Summarize`, unchanged.
 */
export class Compact extends AiNode {
  readonly pruneToolOutputs: boolean;
  readonly bindCheckpoints: boolean;
  readonly applyCheckpoints: ApplyCheckpoints;
  readonly summarizer: Summarize;

  constructor(options: CompactOptions = {}) {
    super(options.name ?? OPERATIONS["summaries.session"].id);
    this.pruneToolOutputs = options.pruneToolOutputs ?? false;
    this.bindCheckpoints = options.bindCheckpoints ?? true;
    this.applyCheckpoints = options.applyCheckpoints ?? APPLY_CHECKPOINTS.OnThreshold;
    this.summarizer = new Summarize(options);
  }

  async run(input: AiNodeInput, step: AiGraphStep): Promise<AiNodeOutput> {
    const summarizer = this.summarizer;
    let context = input.context;
    if (summarizer.blockedByFailure(context)) {
      return AiNodeOutput.success();
    }
    const over = await summarizer.threshold(context, step.generator);
    const fits = (ctx: AiAgentContext): boolean => over !== null && summarizer.size(ctx) <= over;
    const cadence = fits(context) && (await this.cadenceDue(context, over, step));
    let state: CompactState = nextCompactState(
      CompactState.Measuring,
      cadence ? CompactEvent.CadenceDue : fits(context) ? CompactEvent.SizeUnder : CompactEvent.SizeOver,
    );
    const emitted: AiMessage[] = [];
    const tried = { checkpoint: false, prune: false };
    while (state === CompactState.StillOver) {
      const tokensBefore = summarizer.size(context);
      let fields: RecordFields | null = null;
      let event: CompactEvent = CompactEvent.NothingToApply;
      if (!tried.checkpoint) {
        tried.checkpoint = true;
        const ready = this.canBind(context, tokensBefore, await this.hardLimit(context, step)) ? this.readyCheckpoint(context, over) : null;
        if (ready !== null) {
          fields = { activeSummaryId: ready.checkpoint.id, covers: ready.covers };
          event = CompactEvent.CheckpointApplied;
        }
      }
      if (fields === null && this.pruneToolOutputs && !tried.prune && !cadence) {
        tried.prune = true;
        fields = this.shrunk(context);
        event = CompactEvent.Pruned;
      }
      if (fields !== null) {
        this.announce(context, step, over, tokensBefore, fields.covers?.length ?? 0);
        const id = step.ids();
        const draft = this.record(id, tokensBefore, tokensBefore, fields);
        const staged = this.record(id, tokensBefore, summarizer.size(aiAgentContextAppended(context, draft)), fields);
        context = aiAgentContextAppended(context, staged);
        emitted.push(staged);
      } else {
        event = cadence ? CompactEvent.CadenceEmpty : CompactEvent.NothingToApply;
      }
      state = nextCompactState(state, event);
      if (state === CompactState.CheckpointReady) {
        state = nextCompactState(state, fits(context) ? CompactEvent.SizeUnder : CompactEvent.SizeOver);
      }
    }
    if (state !== CompactState.Gap) {
      return AiNodeOutput.success(emitted);
    }
    const out = await summarizer.run({ context }, step);
    if (out.outcome !== AiOutcome.Success) {
      return out;
    }
    const failed = out.messages.some((message) => aiMessageExtensions(message, AiSummaryFailedExtension).length > 0);
    const event = failed ? CompactEvent.SummarizerError : out.messages.length === 0 ? CompactEvent.NothingToSummarise : CompactEvent.SummarizerOk;
    nextCompactState(state, event);
    return AiNodeOutput.success([...emitted, ...out.messages]);
  }

  /** Checkpoints bind at turn start: when the turn has generated nothing yet, or when the window itself is at risk. */
  private canBind(context: AiAgentContext, size: number, hardLimit: number): boolean {
    if (!this.bindCheckpoints) {
      return false;
    }
    return !this.generated(context) || size > hardLimit;
  }

  /** Under the threshold, at turn start, the cadence policy may still bind a ready checkpoint (never a call, never a prune). */
  private async cadenceDue(context: AiAgentContext, over: number | null, step: AiGraphStep): Promise<boolean> {
    if (!this.bindCheckpoints || this.applyCheckpoints !== APPLY_CHECKPOINTS.OnCadence) {
      return false;
    }
    const ready = this.readyCheckpoint(context, over);
    if (ready === null) {
      return false;
    }
    const size = this.summarizer.size(context);
    return (
      shouldApplyCheckpoint({
        policy: this.applyCheckpoints,
        size,
        over,
        atTurnStart: !this.generated(context),
        coveredTurns: ready.checkpoint.coveredTurnIds.length,
        keepRecentTurns: this.summarizer.keepRecentTurns,
        windowAtRisk: size > (await this.hardLimit(context, step)),
      }) === CHECKPOINT_DECISION.Apply
    );
  }

  private generated(context: AiAgentContext): boolean {
    return context.turn.messages.some((message) => aiMessageExtensions(message, AiGeneratedExtension).length > 0);
  }

  private async hardLimit(context: AiAgentContext, step: AiGraphStep): Promise<number> {
    return this.summarizer.windowShare(context, step.generator, 1);
  }

  /** The newest stored checkpoint whose covered messages all lie before the recent-turns boundary and are not covered yet. */
  private readyCheckpoint(context: AiAgentContext, over: number | null): { checkpoint: AiCheckpoint; covers: string[] } | null {
    const before = new Set(this.summarizer.covered(context, over).flatMap((message) => (message.id === null ? [] : [message.id])));
    const present = new Set(context.messages.flatMap((message) => (message.id === null ? [] : [message.id])));
    const hidden = hiddenIds(context.messages);
    const known = aiAgentContextSummaries(context);
    let best: { checkpoint: AiCheckpoint; covers: string[] } | null = null;
    for (const checkpoint of context.availableSummaries) {
      const covers = checkpoint.coveredMessageIds.filter((id) => present.has(id));
      if (known.has(checkpoint.id) || covers.length === 0 || covers.some((id) => hidden.has(id) || !before.has(id))) {
        continue;
      }
      const better =
        best === null ||
        checkpoint.revision > best.checkpoint.revision ||
        (checkpoint.revision === best.checkpoint.revision && covers.length > best.covers.length);
      if (better) {
        best = { checkpoint, covers };
      }
    }
    return best;
  }

  /** The deterministic shrink: tool results older than the recent batches, and repeated skill payloads. Null when it changes nothing. */
  private shrunk(context: AiAgentContext): RecordFields | null {
    const inFlight = new Set(context.turn.messages.flatMap((message) => (message.id === null ? [] : [message.id])));
    const cut = shrinkOldToolOutputs(aiAgentContextSentMessages(context), {
      keepRecentBatches: this.summarizer.keepRecentBatches ?? KEEP_RECENT_BATCHES,
      inFlight,
    });
    return cut.toolUseIds.length === 0 && !cut.dedupedSkills ? null : { shrunkToolUseIds: cut.toolUseIds, dedupedSkills: cut.dedupedSkills };
  }

  private record(id: string, tokensBefore: number, tokensAfter: number, fields: RecordFields): AiMessage {
    return stepMessage([AiContextCompactedSchema.parse({ node: this.name, tokensBefore, tokensAfter, ...fields })], { id });
  }

  private announce(context: AiAgentContext, step: AiGraphStep, over: number | null, tokensBefore: number, covers: number): void {
    const { spec, address } = resolveOperation(context.settings.operations, OPERATIONS["summaries.session"].id, context.settings.modelId, step.prompts);
    if (capSpent(context, 0, spec.cap) !== null) {
      return;
    }
    step.hooks.emit(HookEvent.PreCompact, {
      node: this.name,
      reason: this.summarizer.reason(over),
      scope: "turns",
      estimated_tokens: tokensBefore,
      limit: over,
      covers,
      kept: messagesRead(context, AiRead.Transcript).length,
      address,
    });
  }
}
