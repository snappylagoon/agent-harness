import {
  type AiCaller,
  type AiCallError,
  type IdFactory,
  isAiCallError,
  type IAiGenerator,
  AiRole,
  aiMessageExtensions,
  aiMessageModelText,
  aiMessageFromText,
  aiMessageSkills,
  type AiMessage,
  type AiText,
  roughTokenCounter,
  summarize,
  OPERATIONS,
} from "@agent-harness/core";
import type { AiTokenCounter } from "@agent-harness/core/Tokens";
import { saidBlock } from "@agent-harness/core/operations/index";
import { OperationRunStatus, OperationSkipReason, OperationTrigger } from "@agent-harness/core/operations/Run";
import { AiNode, AiNodeOutput } from "../../engine/Node";
import type { AiNodeInput } from "../../engine/Node";
import type { AiGraphStep } from "../../engine/Step";
import { HookEvent } from "../../hooks/Names";
import { aiAgentContextAppended, aiAgentContextEstimatedTokens } from "../../records/Context";
import type { AiAgentContext } from "../../records/Context";
import { AiSummarizedSchema, AiSummaryFailedExtension, AiSummaryFailedSchema, stepMessage, summariesOf } from "../../records/Messages";
import type { IPromptSource } from "../../prompts/Source";
import { KEEP_RECENT_BATCHES, KEEP_RECENT_TURNS } from "../Defaults";
import { AiRead, messagesRead } from "./Read";
import type { SessionSummaryInput } from "../../operations/Chat";
import { runOperation } from "../../operations/RunOperation";
import { operationContextOf } from "../../operations/Wire";
import { capSpent, resolveOperation } from "./SideCall";

/**
 * Put a summary in place of the earlier part of the conversation, so the model is sent less.
 *
 *     const SUMMARIZE = new Summarize({ over: 120_000 });        // entered before every `generate`: it does nothing until the conversation is big
 *
 * It **appends** a summary (a `user` message that says what it is) and an `AiSummarized` record, and leaves the transcript
 * whole: `toContext()` hides the covered messages and shows the summary where the first of them was, so ids, events and the
 * audit trail do not change and only what is sent shrinks. A summary that is later covered by another is hidden in turn.
 *
 * - **The cut is on a safe boundary.** The covered messages end before a user message that follows a finished answer (or an
 *   earlier summary), so a tool call is never separated from its result and the kept part starts with a person's message.
 *   `keepRecentTurns` counts those boundaries from the end: the turn in flight is the last, so `2` keeps it and the one
 *   before.
 * - **A turn too long on its own** has no earlier boundary to cut at: nothing is summarised (a turn is never cut in the
 *   middle).
 * - **`over`** is a size (the provider's count of the last call, plus a rough count of what came after: core `Tokens`)
 *   below which the node does nothing; `null` always summarises. `counter` replaces the rough count with a real tokenizer.
 * - **It compacts all the way**: what it covers is everything before the boundary `keepRecentTurns` back (or, in a long
 *   turn, before the last `keepRecentBatches` batches), not just enough to get under `over`, so the next summary is a
 *   whole turn away. It never summarises what is only a summary (nothing it could gain), so a conversation whose kept turns
 *   alone are over `over` is not summarised again at every model call.
 * - **A failed call is not retried in the same turn** (an `AiSummaryFailed` record says so): the turn goes on with the
 *   context whole, and if the model refuses it as too long, recovery truncates tool results (`Recovery.ts`).
 * - **`overRatio`** sizes it from the called model instead: that share of its context window (its card, or the described
 *   floor of `DEFAULT_CONTEXT_TOKENS`), less the call's own `maxOutputTokens`, which the reply needs. Given with `over`,
 *   the lower of the two is the threshold.
 * - Like the other operation nodes it is a side call, and a failed one does not end the turn unless `required: true`.
 */
export class Summarize extends AiNode {
  private readonly operation = OPERATIONS["summaries.session"].id;
  readonly over: number | null;
  readonly overRatio: number | null;
  readonly keepRecentTurns: number;
  readonly keepRecentBatches: number | null;
  readonly required: boolean;
  // a real tokenizer's count, when the caller has one: it replaces the estimate
  private readonly count: ((context: AiAgentContext) => number) | null;
  private readonly counter: AiTokenCounter;
  private readonly extra: Readonly<Record<string, unknown>>;

  constructor(
    options: {
      over?: number | null;
      overRatio?: number | null;
      keepRecentTurns?: number;
      keepRecentBatches?: number | null;
      count?: ((context: AiAgentContext) => number) | null;
      /** Counts what was appended since the provider last counted: a real tokenizer (default: the rough counter). */
      counter?: AiTokenCounter | null;
      name?: string | null;
      required?: boolean;
      options?: Readonly<Record<string, unknown>>;
    } = {},
  ) {
    super(options.name ?? OPERATIONS["summaries.session"].id);
    const keepRecentTurns = options.keepRecentTurns ?? KEEP_RECENT_TURNS;
    const keepRecentBatches = options.keepRecentBatches === undefined ? KEEP_RECENT_BATCHES : options.keepRecentBatches;
    const over = options.over ?? null;
    const overRatio = options.overRatio ?? null;
    if (keepRecentTurns < 1) {
      throw new Error("keepRecentTurns is at least 1: the turn in flight is never summarised");
    }
    if (keepRecentBatches !== null && keepRecentBatches < 1) {
      throw new Error("keepRecentBatches is at least 1 (or null, to never cut inside a turn)");
    }
    if (overRatio !== null && !(overRatio > 0 && overRatio < 1)) {
      throw new Error("overRatio is a share of the model's window, between 0 and 1");
    }
    this.over = over;
    this.overRatio = overRatio;
    this.keepRecentTurns = keepRecentTurns;
    this.required = options.required ?? false;
    this.keepRecentBatches = keepRecentBatches;
    this.count = options.count ?? null;
    this.counter = options.counter ?? roughTokenCounter;
    this.extra = options.options ?? {};
  }

  async run(input: AiNodeInput, step: AiGraphStep): Promise<AiNodeOutput> {
    const context = input.context;
    if (this.failedThisTurn(context)) {
      return AiNodeOutput.success();
    }
    const over = await this.threshold(context, step.generator);
    if (over !== null && this.size(context) <= over) {
      return AiNodeOutput.success();
    }
    let covered = this.covered(context);
    let inside = false;
    if (!this.worthSummarising(context, covered)) {
      // no earlier turn to cut at: the tool loop of the turn in flight, between its batches
      covered = this.coveredInTurn(context);
      inside = true;
    }
    if (!this.worthSummarising(context, covered)) {
      return AiNodeOutput.success();
    }
    const id = this.operation;
    const { spec, address } = resolveOperation(context.settings.operations, id, context.settings.modelId, step.prompts);
    // an earlier summary is carried forward (`previousSummary`), not retold as a message of the conversation
    const earlier = summariesOf(context.messages);
    const prior = covered.filter((message) => message.id !== null && earlier.has(message.id));
    const fresh = covered.filter((message) => !(message.id !== null && earlier.has(message.id)));
    const previous = prior.at(-1);
    // the messages the previous summary kept word for word are offered again, from its record (never parsed from its text)
    const before = previous?.id === undefined || previous.id === null ? undefined : earlier.get(previous.id);
    const carried = (before?.kept ?? []).map((one) => aiMessageFromText(AiRole.USER, one.text, { id: one.id }));
    // the cut is this node's: `keepRecent` is never taken from the call's own arguments
    const extra: Record<string, unknown> = {
      ...this.extra,
      keepRecent: 0,
      previousSummary: previous === undefined ? null : (before?.body ?? ""),
      carried,
    };
    if (inside && extra["keep"] === undefined) {
      // work in progress: what to carry on from
      extra["keep"] = "what has been found, what was tried and failed, and what is left to do for the latest request";
    }
    const tokensBefore = this.size(context);
    // with the side calls' allowance spent the run is skipped (`budget_spent`): the hook is for a call that is made
    if (capSpent(context, 0, spec.cap) === null) {
      step.hooks.emit(HookEvent.PreCompact, {
        node: this.name,
        reason: this.reason(over),
        scope: inside ? "tool_loop" : "turns",
        estimated_tokens: tokensBefore,
        limit: over,
        covers: covered.length,
        kept: Math.max(0, messagesRead(context, AiRead.Transcript).length - covered.length),
        address,
      });
    }
    // a cancel stops the model call in flight; the run is the one `operation.*` event
    const given: SessionSummaryInput = { input: fresh, extra };
    const outcome = await runOperation<SessionSummaryInput, AiSummary>(
      { id, required: this.required },
      given,
      operationContextOf(step, context, { operation: id, node: this.name, trigger: OperationTrigger.Turn }),
    );
    if (outcome.run.skipReason === OperationSkipReason.Canceled) {
      // a cancel is not a failed operation: the turn ends canceled
      return AiNodeOutput.canceled(outcome.error?.message ?? "canceled");
    }
    if (outcome.run.status === OperationRunStatus.Ok && outcome.value !== undefined) {
      // the run carries the summary (its text, what it covers, what it kept) for the session's projection
      return AiNodeOutput.success(summaryMessages({ node: this.name, result: outcome.value, covered, fresh, carried, ids: step.ids }).messages);
    }
    if (outcome.propagate && outcome.error !== undefined) {
      return AiNodeOutput.failed(outcome.error);
    }
    if (outcome.run.status === OperationRunStatus.Failed && outcome.error !== undefined) {
      const failed = AiSummaryFailedSchema.parse({ node: this.name, code: outcome.error.code, message: outcome.error.message });
      return AiNodeOutput.success([stepMessage([failed])]);
    }
    return AiNodeOutput.success();
  }

  /**
   * The size past which this node summarises: `over`, or `overRatio` of the called model's window less the call's output
   * reserve. A model whose card cannot be read is taken at the described floor.
   */
  async threshold(context: AiAgentContext, generator: IAiGenerator): Promise<number | null> {
    if (this.overRatio === null) {
      return this.over;
    }
    const sized = await this.windowShare(context, generator, this.overRatio);
    // given both, the lower: a fixed number never lets a small window overflow
    return this.over === null ? sized : Math.min(this.over, sized);
  }

  private async windowShare(context: AiAgentContext, generator: IAiGenerator, ratio: number): Promise<number> {
    let window = DEFAULT_CONTEXT_TOKENS;
    const found = await generator.capabilities(context.settings.modelId);
    if (!isAiCallError(found) && found.input.maxTokens) {
      window = found.input.maxTokens;
    }
    return Math.max(1, Math.trunc(ratio * window) - context.settings.maxOutputTokens);
  }

  /** Why it compacts: the threshold came from the window share, from the fixed size, or there is none. */
  private reason(over: number | null): "over_ratio" | "over_limit" | "always" {
    if (over === null) {
      return "always";
    }
    return this.overRatio !== null && (this.over === null || over < this.over) ? "over_ratio" : "over_limit";
  }

  private size(context: AiAgentContext): number {
    return this.count !== null ? this.count(context) : aiAgentContextEstimatedTokens(context, this.counter);
  }

  /** A summary of nothing but summaries gains nothing: it is not made. */
  private worthSummarising(context: AiAgentContext, covered: readonly AiMessage[]): boolean {
    const summaries = new Set(summariesOf(context.messages).keys());
    return covered.some((message) => message.id === null || !summaries.has(message.id));
  }

  /** Whether this node already tried and failed in the turn in flight. */
  private failedThisTurn(context: AiAgentContext): boolean {
    return context.turn.messages.some((message) =>
      aiMessageExtensions(message, AiSummaryFailedExtension).some((record) => record.node === this.name),
    );
  }

  /** The messages a summary would stand in for: what the model is shown before the boundary `keepRecentTurns` back. */
  private covered(context: AiAgentContext): readonly AiMessage[] {
    const shown = messagesRead(context, AiRead.Transcript);
    const summaries = new Set(summariesOf(context.messages).keys());
    const boundaries: number[] = [];
    for (const [index, message] of shown.entries()) {
      const before = shown[index - 1];
      if (
        message.role === AiRole.USER &&
        !(message.id !== null && summaries.has(message.id)) &&
        (index === 0 || (before !== undefined && ((before.id !== null && summaries.has(before.id)) || finishedAnswer(before))))
      ) {
        boundaries.push(index);
      }
    }
    if (boundaries.length < this.keepRecentTurns) {
      return [];
    }
    return shown.slice(0, boundaries[boundaries.length - this.keepRecentTurns]);
  }

  /**
   * The middle of the tool loop of the turn in flight: from just after its question to the end of a batch, leaving the last
   * `keepRecentBatches` batches as they are. A batch is an assistant message that asked for tools and the `tool` message
   * that answered every one of them, so the cut never separates a call from its result and the question stays verbatim.
   */
  private coveredInTurn(context: AiAgentContext): readonly AiMessage[] {
    if (this.keepRecentBatches === null) {
      return [];
    }
    const shown = messagesRead(context, AiRead.Transcript);
    const turnIds = new Set(context.turn.messages.map((m) => m.id));
    const firstId = context.turn.messages[0]?.id;
    const start = shown.findIndex((m) => m.id === firstId);
    if (start < 0) {
      return [];
    }
    // the index of the message that ends each batch
    const batches: number[] = [];
    for (let index = start + 1; index < shown.length - 1; index += 1) {
      const asked = shown[index] as AiMessage;
      const answered = shown[index + 1] as AiMessage;
      const uses = asked.content.filter((part) => part.kind === "tool_use").map((part) => (part.kind === "tool_use" ? part.toolUseId : ""));
      const results = new Set(answered.content.filter((part) => part.kind === "tool_result").map((part) => (part.kind === "tool_result" ? part.toolUseId : "")));
      if (
        turnIds.has(asked.id) &&
        asked.role === AiRole.ASSISTANT &&
        uses.length > 0 &&
        answered.role === AiRole.TOOL &&
        uses.every((use) => results.has(use))
      ) {
        batches.push(index + 1);
      }
    }
    if (batches.length <= this.keepRecentBatches) {
      return [];
    }
    return shown.slice(start + 1, (batches[batches.length - this.keepRecentBatches - 1] as number) + 1);
  }
}

// the window of a model whose card cannot be read: the floor Bedrock describes Claude at (`bedrock/describe`)
export const DEFAULT_CONTEXT_TOKENS = 200_000;

const SUMMARY_LEAD =
  "Summary of the earlier conversation (the messages before this point are left out; this stands in for them):";

const KEPT_LEAD =
  "Messages the person wrote earlier, kept word for word as a record of what they said, not as new requests:";

/** An assistant message that ends an exchange: it asks for no tools. */
function finishedAnswer(message: AiMessage): boolean {
  return message.role === AiRole.ASSISTANT && !message.content.some((part) => part.kind === "tool_use");
}

/** What the `summarize` operation answers when it worked. */
type AiSummary = Exclude<Awaited<ReturnType<typeof summarize>>, AiCallError>;

/** What compaction re-attaches of skill bodies, in characters: one body at most, and all bodies together (about 5k and 25k tokens). */
export const KEPT_SKILL_CHARS = 20_000;
export const KEPT_SKILLS_TOTAL_CHARS = 100_000;

/**
 * The newest body of each skill in the covered messages, newest first while the budget lasts, returned oldest to newest.
 * A body longer than the per-skill cap is skipped.
 */
export function keptSkillParts(covered: readonly AiMessage[]): readonly AiText[] {
  const seen = new Set<string>();
  const kept: AiText[] = [];
  let spent = 0;
  for (const message of [...covered].reverse()) {
    for (const part of [...aiMessageSkills(message)].reverse()) {
      const name = part.source?.name as string;
      if (seen.has(name)) {
        continue;
      }
      seen.add(name);
      if (part.text.length > KEPT_SKILL_CHARS || spent + part.text.length > KEPT_SKILLS_TOTAL_CHARS) {
        continue;
      }
      spent += part.text.length;
      kept.push(part);
    }
  }
  return kept.reverse();
}

/** The two messages a summary is stored as: its text (a `user` message that says what it is) and the record that says what it covers. */
export function summaryMessages(input: {
  readonly node: string;
  readonly result: AiSummary;
  readonly covered: readonly AiMessage[];
  readonly fresh: readonly AiMessage[];
  readonly carried: readonly AiMessage[];
  readonly ids: IdFactory;
}): { readonly summaryId: string; readonly covers: readonly string[]; readonly messages: readonly [AiMessage, AiMessage] } {
  const { result } = input;
  const leftOut = result.leftOut ? `\n\nLeft out: ${result.leftOut}` : "";
  // the user messages the summary keeps, word for word: copied from the span, never retyped by the model
  const byId = new Map([...input.carried, ...input.fresh].map((message) => [message.id, message]));
  const keptTexts = result.keepMessages.map((id) => ({ id, text: aiMessageModelText(byId.get(id) as AiMessage) }));
  const said = result.keepMessages.map((id) => saidBlock(id, aiMessageModelText(byId.get(id) as AiMessage)));
  const kept = said.length > 0 ? `\n\n${KEPT_LEAD}\n\n${said.join("\n\n")}` : "";
  const text = `${SUMMARY_LEAD}\n\n${result.text}${leftOut}${kept}`;
  const made = aiMessageFromText(AiRole.USER, text, { id: input.ids() });
  // the newest skill bodies stay visible to the model, after the text (aiMessageModelText skips them, so the stored body is unchanged)
  const summary: AiMessage = { ...made, content: [...made.content, ...keptSkillParts(input.covered)] };
  const summaryId = summary.id as string;
  const covers = input.covered.map((message) => message.id).filter((id): id is string => id !== null);
  const record = AiSummarizedSchema.parse({
    node: input.node,
    summaryMessageId: summaryId,
    body: `${result.text}${leftOut}`.trim(),
    covers,
    leftOut: result.leftOut,
    keptMessages: result.keepMessages,
    skippedMessages: result.skippedMessages,
    kept: keptTexts,
    overBudget: result.overBudget,
    address: result.address,
    usage: result.usage,
  });
  return { summaryId, covers, messages: [summary, stepMessage([record], { id: input.ids() })] as const };
}

/** How an on-demand compaction ended (docs/AGENT_SESSIONS.md, "Compacting now"). */
export const CompactionKind = {
  /** Nothing the model is shown can be put in a summary: no turn yet, or only a summary so far. */
  NothingToCompact: "nothing_to_compact",
  /** The summarize call failed (or was canceled): the error says why; nothing was changed. */
  Failed: "failed",
  /** A summary was made: `messages` is what to append to the transcript. */
  Compacted: "compacted",
} as const;
export type CompactionKind = (typeof CompactionKind)[keyof typeof CompactionKind];

export type CompactionOutcome =
  | { readonly kind: typeof CompactionKind.NothingToCompact }
  | { readonly kind: typeof CompactionKind.Failed; readonly error: AiCallError }
  | {
      readonly kind: typeof CompactionKind.Compacted;
      /** The summary's text message, then its record: appended in this order. */
      readonly messages: readonly [AiMessage, AiMessage];
      readonly summaryMessageId: string;
      readonly covers: number;
      /** What the model is shown, estimated, before and after (the rough count of the messages: the system prompt and tools are not in it). */
      readonly estimatedTokensBefore: number;
      readonly estimatedTokensAfter: number;
      readonly address: string;
      readonly usage: AiSummary["usage"];
    };

/** What an on-demand compaction calls the model with: the agent's own client, prompts, redactor and ids. */
export type CompactionIo = {
  readonly generator: IAiGenerator;
  readonly prompts: IPromptSource | null;
  readonly redact: ((text: string) => string) | null;
  readonly ids: IdFactory;
  readonly caller: AiCaller | null;
  readonly stop?: Promise<string>;
  readonly counter?: AiTokenCounter;
};

/**
 * Summarise the conversation now, whatever its size: what the `Summarize` node does past its threshold, with the same cut
 * rules (a summary of nothing but summaries is not made, an earlier summary is carried forward), the same operation, prompt
 * and settings (`operations.summarize`), but over everything the model is shown (no recent turns are kept: the latest user
 * message is kept word for word by the operation itself). `instructions` is what the person wants kept (`keep`). It changes
 * nothing: the caller stores `messages`.
 */
export async function compactContext(
  context: AiAgentContext,
  io: CompactionIo,
  options: { readonly node?: string; readonly instructions?: string | null } = {},
): Promise<CompactionOutcome> {
  const node = options.node ?? "compaction";
  const counter = io.counter ?? roughTokenCounter;
  const covered = messagesRead(context, AiRead.Transcript);
  const earlier = summariesOf(context.messages);
  if (!covered.some((message) => message.id === null || !earlier.has(message.id))) {
    return { kind: CompactionKind.NothingToCompact };
  }
  const { spec, address } = resolveOperation(context.settings.operations, OPERATIONS["summaries.session"].id, context.settings.modelId, io.prompts);
  const args: Record<string, unknown> = { ...spec.options, settings: spec.knobs };
  delete args["keepRecent"];
  const keep = (options.instructions ?? "").trim();
  if (keep !== "") {
    args["keep"] = keep;
  }
  const prior = covered.filter((message) => message.id !== null && earlier.has(message.id));
  const fresh = covered.filter((message) => !(message.id !== null && earlier.has(message.id)));
  const previous = prior.at(-1);
  const before = previous?.id === undefined || previous.id === null ? undefined : earlier.get(previous.id);
  const carried = (before?.kept ?? []).map((one) => aiMessageFromText(AiRole.USER, one.text, { id: one.id }));
  const result = await summarize(address, fresh, {
    keepRecent: 0,
    previousSummary: previous === undefined ? null : (before?.body ?? ""),
    carried,
    client: io.generator,
    caller: io.caller,
    ...(io.stop === undefined ? {} : { stop: io.stop }),
    redact: io.redact,
    prompt: spec.prompt,
    ...args,
  });
  if (isAiCallError(result)) {
    return { kind: CompactionKind.Failed, error: result };
  }
  const made = summaryMessages({ node, result, covered, fresh, carried, ids: io.ids });
  // the rough count of what the model is shown, before and after alike (the provider's own count of the last call is of a request that no longer stands)
  const sizeOf = (ctx: AiAgentContext): number => counter(messagesRead(ctx, AiRead.Transcript));
  const after = sizeOf(aiAgentContextAppended(aiAgentContextAppended(context, made.messages[0]), made.messages[1]));
  return {
    kind: CompactionKind.Compacted,
    messages: made.messages,
    summaryMessageId: made.summaryId,
    covers: made.covers.length,
    estimatedTokensBefore: sizeOf(context),
    estimatedTokensAfter: after,
    address: result.address,
    usage: result.usage,
  };
}

export const SUMMARIZE = new Summarize();
