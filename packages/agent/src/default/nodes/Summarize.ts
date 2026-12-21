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
  AiErrorCode,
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
import { SUMMARY_ATTEMPT_TIMEOUT_MS, runOperation } from "../../operations/RunOperation";
import type { OperationOutcome } from "../../operations/RunOperation";
import { operationContextOf } from "../../operations/Wire";
import { capSpent, resolveOperation } from "./SideCall";

export class Summarize extends AiNode {
  private readonly operation = OPERATIONS["summaries.session"].id;
  readonly over: number | null;
  readonly overRatio: number | null;
  readonly keepRecentTurns: number;
  readonly keepRecentBatches: number | null;
  readonly required: boolean;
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
    if (this.blockedByFailure(context)) {
      return AiNodeOutput.success();
    }
    const over = await this.threshold(context, step.generator);
    if (over !== null && this.size(context) <= over) {
      return AiNodeOutput.success();
    }
    let covered = this.covered(context, over);
    let inside = false;
    if (!this.worthSummarising(context, covered)) {
      covered = this.coveredInTurn(context);
      inside = true;
    }
    if (!this.worthSummarising(context, covered)) {
      return AiNodeOutput.success();
    }
    const id = this.operation;
    const { spec, address } = resolveOperation(context.settings.operations, id, context.settings.modelId, step.prompts);
    const earlier = summariesOf(context.messages);
    const prior = covered.filter((message) => message.id !== null && earlier.has(message.id));
    const fresh = covered.filter((message) => !(message.id !== null && earlier.has(message.id)));
    const previous = prior.at(-1);
    const before = previous?.id === undefined || previous.id === null ? undefined : earlier.get(previous.id);
    const carried = (before?.kept ?? []).map((one) => aiMessageFromText(AiRole.USER, one.text, { id: one.id }));
    const extra: Record<string, unknown> = {
      ...this.extra,
      keepRecent: 0,
      previousSummary: previous === undefined ? null : (before?.body ?? ""),
      carried,
    };
    if (inside && extra["keep"] === undefined) {
      extra["keep"] = "what has been found, what was tried and failed, and what is left to do for the latest request";
    }
    const tokensBefore = this.size(context);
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
    const given: SessionSummaryInput = { input: fresh, extra };
    let builtMessages: readonly [AiMessage, AiMessage] | null = null;
    const attempt = (): Promise<OperationOutcome<AiSummary>> =>
      runOperation<SessionSummaryInput, AiSummary>(
        {
          id,
          required: this.required,
          announceStart: true,
          decorate: (value) => {
            const made = summaryMessages({ node: this.name, result: value, covered, fresh, carried, ids: step.ids });
            builtMessages = made.messages;
            const after = this.size(aiAgentContextAppended(aiAgentContextAppended(context, made.messages[0]), made.messages[1]));
            return { ...value, tokensBefore, tokensAfter: after };
          },
        },
        given,
        operationContextOf(step, context, { operation: id, node: this.name, trigger: OperationTrigger.Turn, timeoutMs: SUMMARY_ATTEMPT_TIMEOUT_MS }),
      );
    let outcome = await attempt();
    for (let retry = 0; retry < INVALID_OUTPUT_RETRIES && outcome.error?.code === AiErrorCode.InvalidOutput && outcome.run.status === OperationRunStatus.Failed; retry += 1) {
      outcome = await attempt();
    }
    if (outcome.run.skipReason === OperationSkipReason.Canceled) {
      return AiNodeOutput.canceled(outcome.error?.message ?? "canceled");
    }
    if (outcome.run.status === OperationRunStatus.Ok && outcome.value !== undefined) {
      return AiNodeOutput.success(
        builtMessages ?? summaryMessages({ node: this.name, result: outcome.value, covered, fresh, carried, ids: step.ids }).messages,
      );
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

  async threshold(context: AiAgentContext, generator: IAiGenerator): Promise<number | null> {
    if (this.overRatio === null) {
      return this.over;
    }
    const sized = await this.windowShare(context, generator, this.overRatio);
    return this.over === null ? sized : Math.min(this.over, sized);
  }

  private async windowShare(context: AiAgentContext, generator: IAiGenerator, ratio: number): Promise<number> {
    let window = DEFAULT_CONTEXT_TOKENS;
    const found = await generator.capabilities(context.settings.modelId);
    if (!isAiCallError(found) && found.input.maxTokens) {
      window = found.input.maxTokens;
    }
    const share = Math.trunc(ratio * window);
    return Math.max(1, share - Math.min(context.settings.maxOutputTokens, Math.trunc(share * MAX_OUTPUT_DEDUCTION)));
  }

  private reason(over: number | null): "over_ratio" | "over_limit" | "always" {
    if (over === null) {
      return "always";
    }
    return this.overRatio !== null && (this.over === null || over < this.over) ? "over_ratio" : "over_limit";
  }

  private size(context: AiAgentContext): number {
    return this.count !== null ? this.count(context) : aiAgentContextEstimatedTokens(context, this.counter);
  }

  private worthSummarising(context: AiAgentContext, covered: readonly AiMessage[]): boolean {
    const summaries = new Set(summariesOf(context.messages).keys());
    return covered.some((message) => message.id === null || !summaries.has(message.id));
  }

  /** A failed summary pauses compaction for a few steps, not for the rest of the turn: the context keeps growing. */
  private blockedByFailure(context: AiAgentContext): boolean {
    const messages = context.turn.messages;
    const failedAt = messages.findLastIndex((message) =>
      aiMessageExtensions(message, AiSummaryFailedExtension).some((record) => record.node === this.name),
    );
    return failedAt >= 0 && messages.length - failedAt - 1 < RETRY_AFTER_MESSAGES;
  }

  private covered(context: AiAgentContext, over: number | null): readonly AiMessage[] {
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
    if (boundaries.length === 0) {
      return [];
    }
    const preferred =
      boundaries.length >= this.keepRecentTurns
        ? shown.slice(0, boundaries[boundaries.length - this.keepRecentTurns])
        : [];
    if (over === null || this.keepRecentTurns <= 1 || boundaries.length < 2) {
      return preferred;
    }
    const kept = preferred.length === 0 ? shown : shown.slice(preferred.length);
    const keptTokens = this.counter(kept);
    const preferredWorth = this.worthSummarising(context, preferred);
    if (preferredWorth && keptTokens <= over) {
      return preferred;
    }
    // When the preferred keepRecentTurns cut either covers nothing new (for example after switching to a
    // smaller-window model with only 2 turns in history) or still leaves kept turns above the model's
    // threshold, fall back to keeping only the turn in flight (keepRecentTurns = 1).
    if (!preferredWorth || keptTokens > over) {
      const tightened = shown.slice(0, boundaries[boundaries.length - 1]);
      if (this.worthSummarising(context, tightened)) {
        return tightened;
      }
    }
    return preferred;
  }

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

export const DEFAULT_CONTEXT_TOKENS = 200_000;

/** Messages the turn adds after a failed summary before the next try (three tool batches). */
export const RETRY_AFTER_MESSAGES = 6;

/** Tries again at once when the model answered, but not in the shape asked for. */
export const INVALID_OUTPUT_RETRIES = 1;

/** The output allowance takes at most this share off the share of the window, so a large allowance cannot make compaction run at every step. */
export const MAX_OUTPUT_DEDUCTION = 0.5;

const SUMMARY_LEAD =
  "Summary of the earlier conversation (the messages before this point are left out; this stands in for them):";

const KEPT_LEAD =
  "Messages the person wrote earlier, kept word for word as a record of what they said, not as new requests:";

function finishedAnswer(message: AiMessage): boolean {
  return message.role === AiRole.ASSISTANT && !message.content.some((part) => part.kind === "tool_use");
}

type AiSummary = Exclude<Awaited<ReturnType<typeof summarize>>, AiCallError>;

export const KEPT_SKILL_CHARS = 20_000;
export const KEPT_SKILLS_TOTAL_CHARS = 100_000;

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
  const byId = new Map([...input.carried, ...input.fresh].map((message) => [message.id, message]));
  const keptTexts = result.keepMessages.map((id) => ({ id, text: aiMessageModelText(byId.get(id) as AiMessage) }));
  const said = result.keepMessages.map((id) => saidBlock(id, aiMessageModelText(byId.get(id) as AiMessage)));
  const kept = said.length > 0 ? `\n\n${KEPT_LEAD}\n\n${said.join("\n\n")}` : "";
  const text = `${SUMMARY_LEAD}\n\n${result.text}${leftOut}${kept}`;
  const made = aiMessageFromText(AiRole.USER, text, { id: input.ids() });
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

export const CompactionKind = {
  NothingToCompact: "nothing_to_compact",
  Failed: "failed",
  Compacted: "compacted",
} as const;
export type CompactionKind = (typeof CompactionKind)[keyof typeof CompactionKind];

export type CompactionOutcome =
  | { readonly kind: typeof CompactionKind.NothingToCompact }
  | { readonly kind: typeof CompactionKind.Failed; readonly error: AiCallError }
  | {
      readonly kind: typeof CompactionKind.Compacted;
      readonly messages: readonly [AiMessage, AiMessage];
      readonly summaryMessageId: string;
      readonly covers: number;
      readonly estimatedTokensBefore: number;
      readonly estimatedTokensAfter: number;
      readonly address: string;
      readonly usage: AiSummary["usage"];
    };

export type CompactionIo = {
  readonly generator: IAiGenerator;
  readonly prompts: IPromptSource | null;
  readonly redact: ((text: string) => string) | null;
  readonly ids: IdFactory;
  readonly caller: AiCaller | null;
  readonly stop?: Promise<string>;
  readonly counter?: AiTokenCounter;
};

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
