import { assertNever } from "@agent-harness/protocol/Never";
import {
  type AiCaller,
  type AiMessage,
  type IAiGenerator,
  type IdFactory,
  AiRole,
  OPERATIONS,
  aiMessageFromText,
  aiMessageSkills,
  isAiCallError,
  roughTokenCounter,
  aiMessageExtensions,
} from "@agent-harness/core";
import { OperationSkipReason, OperationTrigger } from "@agent-harness/core/Authoring";
import type { OperationRunEvent } from "../../operations/Emit";
import { KEEP_CHARS } from "../../engine/Shrink";
import { AiOperationStartedEvent } from "../../events/Kinds";
import type { AiEmitter } from "../../events/Emitter";
import { compactBlock } from "../../operations/CompactionCall";
import type { CompactBlock, KeptMessage } from "../../operations/CompactionCall";
import type { ModelCallResult } from "../../operations/ModelCall";
import type { StandaloneRun } from "../../operations/Standalone";
import { summarizeTurn } from "../../operations/TurnSummaryCall";
import type { IPromptSource } from "../../prompts/Source";
import { KEPT_LEAD, SUMMARY_LEAD } from "../../records/Checkpoint";
import { aiAgentContextAppended, aiAgentContextCountedTokens, aiAgentContextEstimatedTokens, aiAgentContextSentMessages, aiAgentContextSummaries, aiAgentContextTokenFactor, aiTurnSpendOperationsTokens } from "../../records/Context";
import type { AiAgentContext } from "../../records/Context";
import {
  AiContextCompactedSchema,
  AiSummarizedSchema,
  AiSummaryFailedSchema,
  AiToolRepairedExtension,
  AiTurnSummarizedExtension,
  STEP,
  compactionsOf,
  hiddenIds,
  stepMessage,
  summariesOf,
} from "../../records/Messages";
import type { AiContextCompacted } from "../../records/Messages";
import { operationSettings } from "../../records/Settings";
import { DEFAULT_CONTEXT_TOKENS } from "../Defaults";
import { MAX_KEPT_TRIGGER_SHARE, compactionLimitsOf } from "./Budget";
import type { CompactionLimits } from "./Budget";
import type { IAiCompactionHost, StoredTurnSummary } from "./Host";
import { COMPACT_IDLE, CompactEventKind, CompactFailureReason, CompactStateKind, isCompactFinal, reduceCompact } from "./Machine";
import type { CompactAttempt, CompactEvent, CompactFailure, CompactFinalState, CompactState, CompactTurnFailure } from "./Machine";
import { planCompaction } from "./Plan";
import type { CompactionPlan, CompactionSummaryCall, CompactionTurn } from "./Plan";

export const COMPACTION_NODE = "compaction";
const SUMMARY_CALLS_AT_ONCE = 4;
const COMPACT = OPERATIONS["compaction.context"].id;
const TURN_SUMMARY = OPERATIONS["summaries.turn"].id;

export type CompactionIo = {
  readonly generator: IAiGenerator;
  readonly prompts: IPromptSource | null;
  readonly redact: ((text: string) => string) | null;
  readonly ids: IdFactory;
  readonly caller: AiCaller | null;
  readonly signal: AbortSignal;
  readonly host: IAiCompactionHost | null;
  /** The turn in flight, or null when none runs (`/compact`). */
  readonly runningTurnId: string | null;
  readonly report: AiEmitter | null;
  /** Without a `report` (a pass made by hand): told of every operation run, so that its calls reach the ledger. */
  readonly calls?: (event: OperationRunEvent) => Promise<void>;
  readonly now?: () => Date;
};

/**
 * History that is sent to an external harness: its own limits, and only what is said of each message. Recent content
 * takes what the block and the rest of the prompt leave. Tool results are not sent, so none is cut.
 */
export type CompactionReplay = {
  readonly limits: CompactionLimits;
  /** The size of the whole prompt that this context gives. */
  sizeOf(context: AiAgentContext): number;
  recentTokens(blockTokens: number): number;
  recentCounter(messages: readonly AiMessage[]): number;
};

export type CompactionOptions = {
  readonly replay?: CompactionReplay;
  /** `/compact`: compact now, whatever the size, and keep only the newest item. */
  readonly manual?: boolean;
  readonly instructions?: string | null;
  /** Called once, before the first model call. */
  readonly starting?: (about: { readonly tokens: number; readonly limit: number; readonly covers: number; readonly kept: number; readonly inTurn: boolean }) => void;
};

export type CompactionMade = {
  readonly message: AiMessage;
  readonly block: CompactBlock;
  readonly covers: readonly string[];
  readonly coveredTurnIds: readonly string[];
  readonly throughMessageId: string | null;
  readonly inTurn: boolean;
};

export type CompactionPass = {
  readonly state: CompactFinalState;
  /** What the turn appends, in order. The last one is the record of the pass, when it did something. */
  readonly messages: readonly AiMessage[];
  readonly made: CompactionMade | null;
  readonly tokensBefore: number;
  readonly tokensAfter: number;
};

/** The model's input limit, the trigger and the hard limit of the next call. */
export async function limitsOf(context: AiAgentContext, generator: IAiGenerator): Promise<CompactionLimits & { readonly window: number }> {
  const options = operationSettings(context.settings.operations, COMPACT).options;
  const found = await generator.capabilities(context.settings.modelId);
  const input = isAiCallError(found) ? undefined : found.input;
  const declared = [input?.maxTokens, input?.maxPromptTokens].filter((value): value is number => value !== undefined && value !== null);
  const window = declared.length === 0 ? DEFAULT_CONTEXT_TOKENS : Math.min(...declared);
  return { ...compactionLimitsOf(options, window, context.settings.maxOutputTokens), window };
}

/** The kept sizes, scaled down together when the trigger is too small for them. */
export function keptSizes(trigger: number, recent: number, block: number): { readonly recent: number; readonly block: number } {
  const most = Math.max(2, Math.trunc(trigger * MAX_KEPT_TRIGGER_SHARE));
  if (recent + block <= most) {
    return { recent, block };
  }
  const share = most / (recent + block);
  return { recent: Math.max(1, Math.trunc(recent * share)), block: Math.max(1, Math.trunc(block * share)) };
}

type History = {
  readonly turns: readonly CompactionTurn[];
  readonly turnOf: ReadonlyMap<string, string>;
  readonly covered: ReadonlySet<string>;
  readonly compactedThrough: string | null;
  readonly runningTurnId: string | null;
};

function coveredIds(context: AiAgentContext): Set<string> {
  const found = new Set<string>();
  for (const summary of summariesOf(context.messages).values()) {
    summary.covers.forEach((id) => found.add(id));
  }
  for (const record of compactionsOf(context.messages)) {
    record.covers.forEach((id) => found.add(id));
  }
  return found;
}

/** The turns of the transcript with their messages, the covered ones too. The host names them; without one a final answer ends a turn. */
function historyOf(context: AiAgentContext, io: CompactionIo): History {
  const summaries = aiAgentContextSummaries(context);
  const repaired = new Set(
    context.messages.flatMap((message) => (message.role === STEP ? aiMessageExtensions(message, AiToolRepairedExtension).flatMap((one) => one.hides) : [])),
  );
  const own = new Set(context.turn.messages.map((message) => message.id));
  const turns: { turnId: string; messages: AiMessage[] }[] = [];
  const turnOf = new Map<string, string>();
  const covered = coveredIds(context);
  let guessed: string | null = null;
  let answered = true;
  for (const message of context.messages) {
    const id = message.id;
    if (!message.role.sent || id === null || summaries.has(id) || repaired.has(id)) {
      continue;
    }
    const running = io.runningTurnId !== null && own.has(id);
    if (message.role === AiRole.USER && answered) {
      guessed = id;
    }
    answered = message.role === AiRole.ASSISTANT && !message.content.some((part) => part.kind === "tool_use");
    const turnId = running ? io.runningTurnId! : (io.host?.turns.get(id) ?? guessed ?? id);
    turnOf.set(id, turnId);
    const last = turns.at(-1);
    if (last?.turnId === turnId) {
      last.messages.push(message);
    } else {
      turns.push({ turnId, messages: [message] });
    }
  }
  const compactedThrough = [...turnOf.keys()].findLast((id) => covered.has(id)) ?? null;
  return { turns, turnOf, covered, compactedThrough, runningTurnId: io.runningTurnId };
}

async function storedSummaries(context: AiAgentContext, io: CompactionIo, turnIds: readonly string[]): Promise<ReadonlyMap<string, StoredTurnSummary>> {
  const found = new Map<string, StoredTurnSummary>(io.host === null ? [] : await io.host.turnSummaries(turnIds));
  // Records of this transcript: all there is without a host.
  for (const message of context.messages) {
    if (message.role !== STEP) {
      continue;
    }
    for (const record of aiMessageExtensions(message, AiTurnSummarizedExtension)) {
      if (record.turnId !== undefined && (io.host === null || !found.has(record.turnId))) {
        found.set(record.turnId, { content: record.text, throughMessageId: record.throughMessageId ?? null });
      }
    }
  }
  return found;
}

/** Binds the newest stored block that covers more than the context already does. No model call. */
function storedBlock(context: AiAgentContext): { readonly record: AiContextCompacted; readonly tokensBefore: number } | null {
  const shown = aiAgentContextSummaries(context);
  const covered = coveredIds(context);
  const hidden = hiddenIds(context.messages);
  const request = context.turn.messages.find((message) => message.role === AiRole.USER)?.id ?? null;
  const present = new Set(context.messages.flatMap((message) => (message.id === null ? [] : [message.id])));
  const ready = [...context.availableSummaries]
    .sort((a, b) => b.coveredMessageIds.length - a.coveredMessageIds.length || b.revision - a.revision)
    .find((checkpoint) => {
      const covers = new Set(checkpoint.coveredMessageIds.filter((id) => present.has(id)));
      return (
        !shown.has(checkpoint.id) &&
        [...covers].some((id) => !hidden.has(id) && id !== request) &&
        [...covered].every((id) => covers.has(id)) &&
        [...shown.keys()].every((id) => !present.has(id) || covers.has(id))
      );
    });
  if (ready === undefined) {
    return null;
  }
  const covers = ready.coveredMessageIds.filter((id) => present.has(id) && id !== request);
  const tokensBefore = aiAgentContextEstimatedTokens(context);
  const record = AiContextCompactedSchema.parse({ node: COMPACTION_NODE, activeSummaryId: ready.id, covers, tokensBefore, tokensAfter: tokensBefore });
  return { record, tokensBefore };
}

function lineOf(kept: readonly KeptMessage[]): KeptMessage[] {
  return kept.map((one) => ({ id: one.id, text: one.text }));
}

/** The body and kept messages of the block the context shows now, and the ids of its summary messages. */
function previousBlock(context: AiAgentContext): { readonly ids: readonly string[]; readonly previous: { body: string; kept: KeptMessage[] } | null } {
  const hidden = hiddenIds(context.messages);
  const shown = [...aiAgentContextSummaries(context)].filter(([id]) => !hidden.has(id));
  if (shown.length === 0) {
    return { ids: [], previous: null };
  }
  const bodies = shown.map(([, summary]) => blockBody(summary.body));
  return { ids: shown.map(([id]) => id), previous: { body: bodies.join("\n\n"), kept: lineOf(shown.flatMap(([, summary]) => summary.kept)) } };
}

/** A stored block is read back whole: the lead and the copied memories are not part of what a model rewrites. */
export function blockBody(content: string): string {
  const body = content.startsWith(SUMMARY_LEAD) ? content.slice(SUMMARY_LEAD.length) : content;
  const memories = body.indexOf("\n<memories>\n");
  const cut = memories < 0 ? body : body.slice(0, body.lastIndexOf("\n\n", memories));
  const kept = cut.indexOf(`\n\n${KEPT_LEAD}`);
  return (kept < 0 ? cut : cut.slice(0, kept)).trim();
}

function reasonOf(result: Extract<ModelCallResult<unknown>, { ok: false }>): CompactFailure {
  const message = result.error?.message ?? null;
  switch (result.reason) {
    case OperationSkipReason.Disabled:
      return { reason: CompactFailureReason.Disabled, message };
    case OperationSkipReason.NoExecutor:
      return { reason: CompactFailureReason.NoExecutor, message };
    case OperationSkipReason.BudgetSpent:
      return { reason: CompactFailureReason.TokenCap, message };
    default:
      return { reason: CompactFailureReason.CallFailed, message };
  }
}

async function inParallel<T>(items: readonly T[], at: number, work: (item: T) => Promise<void>): Promise<void> {
  const waiting = [...items];
  await Promise.all(
    Array.from({ length: Math.min(at, waiting.length) }, async () => {
      for (let next = waiting.shift(); next !== undefined; next = waiting.shift()) {
        await work(next);
      }
    }),
  );
}

type Shrunk = { readonly ids: string[]; readonly keep: Record<string, number> };

/** The tool results to cut: all but the newest tool message, or the newest one, down to what fits. */
function oldResults(context: AiAgentContext): Shrunk {
  const tools = aiAgentContextSentMessages(context).filter((message) => message.role === AiRole.TOOL);
  const ids = tools.slice(0, -1).flatMap((message) =>
    message.content.flatMap((part) => (part.kind === "tool_result" && part.output.length > 2 * KEEP_CHARS ? [part.toolUseId] : [])),
  );
  return { ids, keep: {} };
}

function newestResults(context: AiAgentContext, over: number, most: number, factor: number): Shrunk {
  const newest = aiAgentContextSentMessages(context).findLast((message) => message.role === AiRole.TOOL);
  const results = (newest?.content ?? []).flatMap((part) => (part.kind === "tool_result" && part.output.length > 2 * KEEP_CHARS ? [part] : []));
  const total = results.reduce((sum, part) => sum + part.output.length, 0);
  if (newest === undefined || total === 0) {
    return { ids: [], keep: {} };
  }
  const tokens = Math.max(1, Math.ceil(roughTokenCounter([newest]) * factor));
  // A little more than the excess, for the cut notice. And no more than recent content may take: a count of one
  // result can still be under the provider's, so a result cut only to the line could not fit.
  const share = Math.max(0, Math.min(tokens - over - 200, most)) / tokens;
  return {
    ids: results.map((part) => part.toolUseId),
    keep: Object.fromEntries(results.map((part) => [part.toolUseId, Math.max(KEEP_CHARS, Math.floor(part.output.length * share))])),
  };
}

/**
 * One compaction pass over a context, driven by `reduceCompact`. It appends nothing itself and stores only the turn
 * summaries, each at once: the caller appends `messages` and stores the block in `made`.
 */
export async function compactionPass(context: AiAgentContext, io: CompactionIo, options: CompactionOptions = {}): Promise<CompactionPass> {
  const manual = options.manual === true;
  const settings = operationSettings(context.settings.operations, COMPACT).options;
  const replay = options.replay;
  const limits = replay?.limits ?? (await limitsOf(context, io.generator));
  const appended: AiMessage[] = [];
  let working = context;
  const append = (message: AiMessage): void => {
    appended.push(message);
    working = aiAgentContextAppended(working, message);
  };

  // By hand, sizes before and after are compared and shown, so both are counted the same way.
  const sizeOf = replay === undefined ? (manual ? aiAgentContextCountedTokens : aiAgentContextEstimatedTokens) : (of: AiAgentContext) => replay.sizeOf(of);
  const before = sizeOf(context);
  if (manual || before > limits.trigger) {
    const bound = storedBlock(working);
    if (bound !== null) {
      const applied = aiAgentContextAppended(working, stepMessage([bound.record]));
      const sizes = { tokensBefore: replay === undefined ? bound.record.tokensBefore : before, tokensAfter: (replay === undefined ? aiAgentContextEstimatedTokens : sizeOf)(applied) };
      append(stepMessage([AiContextCompactedSchema.parse({ ...bound.record, ...sizes })], { id: io.ids() }));
    }
  }

  const tokens = sizeOf(working);
  let state: CompactState = reduceCompact(COMPACT_IDLE, {
    kind: CompactEventKind.CheckRequested,
    // By hand, the block only has to be smaller than what it replaces.
    limits: manual ? { trigger: tokens - 1, hardLimit: Number.MAX_SAFE_INTEGER } : { trigger: limits.trigger, hardLimit: limits.hardLimit },
  });
  const dispatch = (event: CompactEvent): void => {
    state = reduceCompact(state, event);
  };
  const canceled = (): boolean => {
    if (io.signal.aborted) {
      dispatch({ kind: CompactEventKind.Cancel });
    }
    return state.kind === CompactStateKind.Cancelled;
  };
  dispatch({ kind: CompactEventKind.Measured, tokens, pruned: false });

  // The sizes are provider tokens, as the window is. Local counts are scaled to them.
  const factor = aiAgentContextTokenFactor(context);
  const counted = (messages: readonly AiMessage[]): number => Math.ceil(roughTokenCounter(messages) * factor);
  const sizes = keptSizes(limits.trigger, settings.recent_tokens ?? 8_000, settings.block_max_tokens ?? 4_000);
  let history: History | null = null;
  let plan: CompactionPlan | null = null;
  let stored: ReadonlyMap<string, StoredTurnSummary> = new Map();
  const summaryOf = new Map<string, string>();
  let made: CompactionMade | null = null;
  let spent = 0;
  const shrunk: Shrunk = { ids: [], keep: {} };

  const run = (): StandaloneRun => ({
    sessionId: context.conversationId ?? "",
    timelineId: context.conversationId ?? "",
    turnId: io.runningTurnId,
    trigger: manual ? OperationTrigger.Manual : OperationTrigger.Turn,
    node: COMPACTION_NODE,
    operations: context.settings.operations,
    main: context.settings.modelId,
    client: io.generator,
    caller: io.caller,
    redact: io.redact,
    prompts: io.prompts,
    sideBudget: { cap: context.budget.maxOperationTokens, spent: () => aiTurnSpendOperationsTokens(context.turn.spend) + spent },
    signal: io.signal,
    report: io.report ?? io.calls ?? null,
    ...(io.now === undefined ? {} : { now: io.now }),
  });

  const summarise = async (call: CompactionSummaryCall, failures: CompactTurnFailure[]): Promise<void> => {
    const extract = io.host !== null && (await io.host.extractsMemories(call.turnId));
    const known = extract ? (await io.host!.memoriesOf([call.turnId])).map((memory) => memory.statement) : [];
    if (io.signal.aborted) {
      return;
    }
    const previous = call.previousThroughMessageId === null ? null : (stored.get(call.turnId)?.content ?? null);
    const result = await summarizeTurn({ messages: call.messages, previousSummary: previous, known, extractMemories: extract, tokenFactor: factor }, run());
    if (!result.ok) {
      failures.push({ turnId: call.turnId, ...reasonOf(result) });
      return;
    }
    const value = result.value;
    spent += value.usage.inputTokens + value.usage.outputTokens;
    summaryOf.set(call.turnId, value.text);
    await io.host?.saveTurnSummary({
      turnId: call.turnId,
      content: value.text,
      producedBy: value.address,
      throughMessageId: call.throughMessageId,
      tokenCount: value.usage.outputTokens,
      replacedTokenCount: value.usage.inputTokens,
      ...(extract ? { memories: value.memories } : {}),
    });
    append(
      stepMessage(
        [
          AiTurnSummarizedExtension.schema.parse({
            node: COMPACTION_NODE,
            text: value.text,
            address: value.address,
            usage: value.usage,
            turnId: call.turnId,
            throughMessageId: call.throughMessageId,
          }),
        ],
        { id: io.ids() },
      ),
    );
  };

  const compose = async (attempt: CompactAttempt): Promise<void> => {
    const at = history!;
    const planned = plan!;
    const block = previousBlock(working);
    const leaving = planned.oldTurns.flatMap((turn) => turn.messages.map((message) => message.id!));
    const covers = [...new Set([...at.covered, ...leaving])];
    const coveredTurnIds = [...new Set([...at.turnOf.keys()].filter((id) => covers.includes(id)).map((id) => at.turnOf.get(id)!))];
    const memories = io.host === null ? [] : await io.host.memoriesOf(coveredTurnIds);
    const result = await compactBlock(
      {
        previous: block.previous,
        turns: planned.oldTurns.map((turn) => {
          // The running request stays in view; the block reads it so that it knows what was asked.
          const asked = turn.turnId === io.runningTurnId ? planned.currentRequest : null;
          const summary = turn.long ? (summaryOf.get(turn.turnId) ?? stored.get(turn.turnId)?.content ?? null) : null;
          return { messages: asked === null ? turn.messages : [asked, ...turn.messages], summary };
        }),
        memories,
        instructions: options.instructions ?? null,
        inView: planned.currentRequest?.id ? [planned.currentRequest.id] : [],
      },
      { blockMaxTokens: sizes.block },
      run(),
    );
    if (!result.ok) {
      dispatch({ kind: CompactEventKind.BlockFailed, attempt, failure: reasonOf(result) });
      return;
    }
    const value = result.value;
    spent += value.usage.inputTokens + value.usage.outputTokens;
    const newest = coveredTurnIds.at(-1);
    const covered = new Set(covers);
    const partial = at.turns.find((turn) => turn.turnId === newest)?.messages.some((message) => !covered.has(message.id!)) === true;
    const id = io.ids();
    const text = aiMessageFromText(AiRole.USER, value.text, { id });
    const skills = value.skills.length > 0 ? value.skills : planned.oldTurns.flatMap((turn) => turn.messages.flatMap((message) => [...aiMessageSkills(message)]));
    made = {
      message: { ...text, content: [...text.content, ...skills] },
      block: value,
      covers: [...covers, ...block.ids],
      coveredTurnIds,
      throughMessageId: partial ? ([...at.turnOf.keys()].findLast((one) => covered.has(one) && at.turnOf.get(one) === newest) ?? null) : null,
      inTurn: coveredTurnIds.length === 1 && newest === io.runningTurnId,
    };
    dispatch({ kind: CompactEventKind.BlockMade, attempt });
  };

  const summarized = (): AiMessage[] =>
    made === null
      ? []
      : [
          made.message,
          stepMessage(
            [
              AiSummarizedSchema.parse({
                node: COMPACTION_NODE,
                summaryMessageId: made.message.id,
                covers: made.covers,
                body: made.block.body,
                kept: made.block.kept,
                keptMessages: made.block.kept.map((one) => one.id),
                address: made.block.address,
                usage: made.block.usage,
              }),
            ],
            { id: io.ids() },
          ),
        ];

  const recordOf = (tokensAfter: number, outcome: AiContextCompacted["outcome"], failureReason: string | null): AiContextCompacted =>
    AiContextCompactedSchema.parse({
      node: COMPACTION_NODE,
      tokensBefore: tokens,
      tokensAfter,
      shrunkToolUseIds: shrunk.ids,
      shrunkKeepChars: shrunk.keep,
      summaryMessageId: made?.message.id ?? null,
      outcome,
      failureReason,
      ...(made === null ? {} : { address: made.block.address }),
    });

  let candidate: AiMessage[] | null = null;
  const withCandidate = (): AiAgentContext => {
    candidate ??= summarized();
    let next = working;
    for (const message of candidate) {
      next = aiAgentContextAppended(next, message);
    }
    return aiAgentContextAppended(next, stepMessage([recordOf(0, null, null)]));
  };
  let after = tokens;
  let announced = false;

  while (!isCompactFinal(state)) {
    if (canceled()) {
      break;
    }
    switch (state.kind) {
      case CompactStateKind.Planning: {
        history = historyOf(working, io);
        const turnIds = history.turns.map((turn) => turn.turnId);
        stored = await storedSummaries(working, io, turnIds);
        const summaries = new Map([...stored].flatMap(([id, row]) => (row.content === null ? [] : [[id, { throughMessageId: row.throughMessageId }] as const])));
        plan = planCompaction({
          turns: history.turns,
          runningTurnId: io.runningTurnId,
          summaries,
          compactedThrough: history.compactedThrough,
          // By hand only the newest item stays.
          recentTokens: manual ? 0 : (replay?.recentTokens(sizes.block) ?? sizes.recent),
          ...(replay === undefined ? {} : { recentCounter: (messages: readonly AiMessage[]) => replay.recentCounter(messages) }),
          longTurnTokens: settings.long_turn_tokens ?? 8_000,
          counter: counted,
        });
        dispatch({ kind: plan.oldTurns.length === 0 ? CompactEventKind.NothingOld : CompactEventKind.PlanReady });
        break;
      }
      case CompactStateKind.SummarizingTurns: {
        const calls = plan!.summaryCalls;
        announced = true;
        options.starting?.({
          tokens,
          limit: limits.trigger,
          covers: plan!.oldTurns.reduce((sum, turn) => sum + turn.messages.length, 0),
          kept: plan!.recent.length,
          inTurn: plan!.oldTurns.every((turn) => turn.turnId === io.runningTurnId),
        });
        if (calls.length > 0 && io.report !== null) {
          await io.report.emit(AiOperationStartedEvent, {
            node: COMPACTION_NODE,
            runId: io.ids(),
            operation: TURN_SUMMARY,
            trigger: manual ? OperationTrigger.Manual : OperationTrigger.Turn,
            count: calls.length,
          });
        }
        const failures: CompactTurnFailure[] = [];
        await inParallel(calls, SUMMARY_CALLS_AT_ONCE, (call) => summarise(call, failures));
        if (!canceled()) {
          dispatch({ kind: CompactEventKind.TurnsSettled, failures });
        }
        break;
      }
      case CompactStateKind.Composing:
        await compose(state.attempt);
        break;
      case CompactStateKind.Verifying: {
        // With nothing changed the count stands: a record alone would switch it from the provider's count to the rough one.
        after = made === null && shrunk.ids.length === 0 ? tokens : sizeOf(withCandidate());
        dispatch({ kind: CompactEventKind.Measured, tokens: after, pruned: state.pruned });
        break;
      }
      case CompactStateKind.Pruning: {
        if (!manual && replay === undefined) {
          const old = oldResults(withCandidate());
          shrunk.ids.push(...old.ids);
          const still = aiAgentContextEstimatedTokens(withCandidate()) - limits.trigger;
          if (still > 0) {
            const newest = newestResults(withCandidate(), still, sizes.recent, factor);
            shrunk.ids.push(...newest.ids);
            Object.assign(shrunk.keep, newest.keep);
          }
        }
        dispatch({ kind: CompactEventKind.Pruned });
        break;
      }
      case CompactStateKind.Idle:
      case CompactStateKind.Measuring:
        throw new Error(`compaction cannot leave ${state.kind}`);
      default:
        return assertNever(state, "compaction state");
    }
    if (io.signal.aborted) {
      canceled();
    }
  }

  const final = state as CompactFinalState;
  switch (final.kind) {
    case CompactStateKind.NotNeeded:
    case CompactStateKind.Cancelled:
      return { state: final, messages: appended, made: null, tokensBefore: before, tokensAfter: (replay === undefined ? aiAgentContextEstimatedTokens : sizeOf)(working) };
    case CompactStateKind.Compacted:
    case CompactStateKind.Short:
    case CompactStateKind.Failed: {
      const outcome = final.kind === CompactStateKind.Compacted ? "compacted" : final.kind === CompactStateKind.Short ? "short" : "failed";
      const failure = final.kind === CompactStateKind.Compacted ? null : final.failure;
      // Verifying counted a candidate that is now what the turn appends.
      for (const message of candidate ?? summarized()) {
        append(message);
      }
      if (failure !== null && (announced || failure.reason !== CompactFailureReason.StillTooLarge)) {
        append(stepMessage([AiSummaryFailedSchema.parse({ node: COMPACTION_NODE, code: failure.reason, message: failure.message ?? "" })], { id: io.ids() }));
      }
      append(stepMessage([recordOf(after, outcome, failure?.reason ?? null)], { id: io.ids() }));
      return { state: final, messages: appended, made, tokensBefore: tokens, tokensAfter: after };
    }
    default:
      throw new Error(`compaction ended in ${String(final)}`);
  }
}

/** The error of a turn whose input cannot be made to fit: nothing is sent. */
export function compactionFailureMessage(pass: CompactionPass & { readonly state: Extract<CompactFinalState, { kind: typeof CompactStateKind.Failed }> }): string {
  const { failure, limits } = pass.state;
  const why = failure.reason === CompactFailureReason.StillTooLarge ? "" : ` Compaction failed: ${failure.reason}${failure.message === null ? "" : ` (${failure.message})`}.`;
  return `The conversation is too large for the model: about ${pass.tokensAfter} tokens, and at most ${limits.hardLimit} can be sent. Nothing was sent.${why}`;
}
