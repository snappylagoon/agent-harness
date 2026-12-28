import { isDeepStrictEqual } from "node:util";

import { z } from "zod";

import {
  repr,
  AiCallerSchema,
  type AiCallError,
  AiUsageSchema,
  AiMessageSchema,
  AiRole,
  aiMessageExtensions,
  aiMessageFromText,
  aiMessageForModel,
  type AiMessage,
  ContextKind,
  type AiSystemPart,
  roughTokenCounter,
  AiToolSchema,
  saidBlock,
} from "@agent-harness/core/Authoring";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { AiCallErrorKind } from "@agent-harness/core/Authoring";
import { aiCallError, aiConversationIssue, aiMessagesCloseOpenToolCalls, aiMessagesOpenToolUseIds } from "@agent-harness/core/Authoring";
import type { AiUsage } from "@agent-harness/core/Authoring";
import { aiMessageWithId } from "@agent-harness/core/Authoring";
import { AiPromptError } from "@agent-harness/core/Authoring";
import { type AiTokenCounter, toolDefinitionTokens } from "@agent-harness/core/Authoring";
import type { AiTool } from "@agent-harness/core/Authoring";
import { InstructionSourceKind } from "../hooks/events/InstructionsLoaded";
import { aiSkillRender, aiSkillRendersWithoutInputs, AiSkillSchema } from "../skills/Skill";
import type { AiToolCall } from "../tools/Call";
import { availableSkills, onDemand, skillsByName, visibleSkills } from "../skills/Listing";
import { callsOf } from "./Calls";
import { withCatalog, withSkillsNote } from "./Catalog";
import { KEEP_CHARS, cutToolResults, dedupeSkillParts } from "../engine/Shrink";
import { AiCheckpointSchema, type AiCheckpoint, KEPT_LEAD, SUMMARY_LEAD } from "./Checkpoint";
import { STEP, AiContextCompactedExtension, type AiContextCompacted, AiGeneratedExtension, AiSummarizedExtension, compactionsOf, hiddenIds, recalledIn, summariesOf } from "./Messages";
import { AiDecimalSchema, decimalAdd } from "./Money";
import { AiRecallSchema, recallMessage, recalledText } from "./Recall";
import { ModelInputSchema } from "./ModelInput";
import type { ModelInput } from "./ModelInput";
import { AiContextSettingsSchema, aiContextSettingsForModel } from "./Settings";
import { ZERO_USAGE, usageSum, usageTotal } from "./Usage";


export const RESUME = "Continue.";

export const AiBudgetDimension = {
  Steps: "steps",
  Tokens: "tokens",
  Cost: "cost",
  Seconds: "seconds",
} as const;
export type AiBudgetDimension = (typeof AiBudgetDimension)[keyof typeof AiBudgetDimension];
export const AiBudgetDimensionSchema = z.enum(AiBudgetDimension);

export const AI_LOOP_BUDGET_DEFAULTS: {
  readonly maxSteps: number | null;
  readonly maxTotalTokens: number | null;
  readonly maxSeconds: number | null;
  readonly wrapUpSeconds: number | null;
  readonly maxCostUsd: number | null;
  readonly maxOperationTokens: number | null;
  readonly countCachedTokens: boolean;
} = {
  maxSteps: null,
  maxTotalTokens: null,
  maxSeconds: null,
  wrapUpSeconds: null,
  maxCostUsd: null,
  maxOperationTokens: null,
  countCachedTokens: false,
};

export const AiLoopBudgetSchema = z
  .strictObject({
    maxSteps: z.number().int().min(1).nullable().default(AI_LOOP_BUDGET_DEFAULTS.maxSteps),
    maxTotalTokens: z.number().int().min(1).nullable().default(AI_LOOP_BUDGET_DEFAULTS.maxTotalTokens),
    maxSeconds: z.number().gt(0).nullable().default(AI_LOOP_BUDGET_DEFAULTS.maxSeconds),
    wrapUpSeconds: z.number().gt(0).nullable().default(null),
    maxCostUsd: z.number().gt(0).nullable().default(null),
    maxOperationTokens: z.number().int().min(1).nullable().default(null),
    countCachedTokens: z.boolean().default(false),
    /** `maxSeconds` does not stop the turn: when it passes, the turn is steered to sum up and tool calls are disabled (sub-agents). */
    softSeconds: z.boolean().optional(),
    /** Tool calls are disabled for this turn/session (e.g. a sub-agent whose soft time limit was reached). */
    toolsDisabled: z.boolean().optional(),
  })
  .readonly();
export type AiLoopBudget = z.infer<typeof AiLoopBudgetSchema>;

export const AiTurnSpendSchema = z
  .strictObject({
    usage: AiUsageSchema.default(() => ZERO_USAGE),
    steps: z.number().int().min(0).default(0),
    toolCalls: z.number().int().min(0).default(0),
    elapsedMs: z.number().int().min(0).default(0),
    heldMs: z.number().int().min(0).default(0),
    costUsd: AiDecimalSchema.nullable().default(null),
    operations: AiUsageSchema.default(() => ZERO_USAGE),
  })
  .readonly();
export type AiTurnSpend = z.infer<typeof AiTurnSpendSchema>;

export function aiTurnSpendTotalTokens(spend: AiTurnSpend): number {
  return usageTotal(spend.usage);
}

export function aiTurnSpendBudgetedTokens(spend: AiTurnSpend, budget: AiLoopBudget): number {
  if (budget.countCachedTokens) {
    return aiTurnSpendTotalTokens(spend);
  }
  return spend.usage.inputTokens + spend.usage.outputTokens;
}

export function aiTurnSpendWithUsage(spend: AiTurnSpend, usage: AiUsage, costUsd: string | null = null): AiTurnSpend {
  const summed = usageSum(spend.usage, usage);
  if (costUsd === null) {
    return AiTurnSpendSchema.parse({ ...spend, usage: summed });
  }
  return AiTurnSpendSchema.parse({ ...spend, usage: summed, costUsd: decimalAdd(spend.costUsd ?? "0", costUsd) });
}

export function aiTurnSpendOperationsTokens(spend: AiTurnSpend): number {
  return usageTotal(spend.operations);
}

export function aiTurnSpendWithOperation(spend: AiTurnSpend, usage: AiUsage): AiTurnSpend {
  return AiTurnSpendSchema.parse({ ...spend, operations: usageSum(spend.operations, usage) });
}

export function aiTurnSpendWithStep(spend: AiTurnSpend): AiTurnSpend {
  return AiTurnSpendSchema.parse({ ...spend, steps: spend.steps + 1 });
}

export function aiTurnSpendWithToolCalls(spend: AiTurnSpend, dispatched: number): AiTurnSpend {
  return AiTurnSpendSchema.parse({ ...spend, toolCalls: spend.toolCalls + dispatched });
}

export function aiTurnSpendWithElapsed(spend: AiTurnSpend, elapsedMs: number): AiTurnSpend {
  return AiTurnSpendSchema.parse({ ...spend, elapsedMs });
}

export function aiTurnSpendWithHeld(spend: AiTurnSpend, heldMs: number): AiTurnSpend {
  return AiTurnSpendSchema.parse({ ...spend, heldMs: spend.heldMs + heldMs });
}


const CONTEXT_SHAPE = {
  system: AiMessageSchema.nullable().default(null),
  messages: z.array(AiMessageSchema).min(1).readonly(),
  tools: z
    .array(AiToolSchema)
    .readonly()
    .default(() => []),
  settings: AiContextSettingsSchema,
};

type ContextFields = {
  readonly system: AiMessage | null;
  readonly messages: readonly AiMessage[];
  readonly tools: readonly AiTool[];
  readonly settings: z.infer<typeof AiContextSettingsSchema>;
};

function checkBase(context: ContextFields, ctx: z.core.$RefinementCtx<unknown>): void {
  const result = ModelInputSchema.safeParse({
    system: context.system,
    messages: context.messages,
    tools: context.tools,
    settings: aiContextSettingsForModel(context.settings),
  });
  if (!result.success) {
    for (const issue of result.error.issues) {
      ctx.addIssue({ code: "custom", message: issue.message, path: issue.path });
    }
  }
}

/** The fields of a turn that no check of the transcript reads: a change of only these needs no new parse of the messages. */
const TURN_OWN_SHAPE = {
  turnId: z.string().min(1),
  caller: AiCallerSchema.nullable().default(null),
  spend: AiTurnSpendSchema.default(() => AiTurnSpendSchema.parse({})),
  startedAt: z.date(),
  recall: AiRecallSchema.nullable().default(null),
};

export const AiTurnContextSchema = z
  .strictObject({
    ...CONTEXT_SHAPE,
    ...TURN_OWN_SHAPE,
  })
  .superRefine((turn, ctx) => {
    checkBase(turn, ctx);
    if (turn.system !== null || turn.tools.length > 0) {
      ctx.addIssue({
        code: "custom",
        message: "a turn carries no system message and no tools: they are the context's",
      });
    }
  })
  .readonly();
export type AiTurnContext = z.infer<typeof AiTurnContextSchema>;

export function aiTurnContextStep(turn: AiTurnContext): number {
  return turn.spend.steps;
}

export function named(messages: readonly AiMessage[], ids: () => string): readonly AiMessage[] {
  return messages.map((message) => (message.id !== null ? message : aiMessageWithId(message, ids())));
}

export const AiAgentContextSchema = z
  .strictObject({
    ...CONTEXT_SHAPE,
    conversationId: z.string().min(1).nullable().default(null),
    skills: z
      .array(AiSkillSchema)
      .readonly()
      .default(() => []),
    availableSummaries: z.array(AiCheckpointSchema).readonly().default(() => []),
    turn: AiTurnContextSchema,
    budget: AiLoopBudgetSchema.default(() => AiLoopBudgetSchema.parse({})),
  })
  .superRefine((context, ctx) => {
    checkBase(context, ctx);
    const turn = context.turn.messages;
    const start = context.messages.length - turn.length;
    if (start < 0 || !turn.every((message, index) => isDeepStrictEqual(context.messages[start + index], message))) {
      ctx.addIssue({ code: "custom", message: "the turn's messages must be the end of the transcript" });
      return;
    }
    if (!isDeepStrictEqual(context.turn.settings, context.settings)) {
      ctx.addIssue({ code: "custom", message: "the turn runs with the context's settings" });
      return;
    }
    const names = context.skills.map((skill) => skill.name);
    if (names.length !== new Set(names).size) {
      ctx.addIssue({ code: "custom", message: "skill names must be unique" });
      return;
    }
    const unrenderable = context.skills.filter((skill) => !aiSkillRendersWithoutInputs(skill)).map((skill) => skill.name);
    if (unrenderable.length > 0) {
      ctx.addIssue({
        code: "custom",
        message: `skills ${repr(unrenderable)} declare required parameters, which nothing can supply yet`,
      });
    }
  })
  .readonly();
export type AiAgentContext = z.infer<typeof AiAgentContextSchema>;

export function aiAgentContextCalls(context: AiAgentContext): readonly AiToolCall[] {
  return callsOf(context.turn.messages, { step: aiTurnContextStep(context.turn) });
}

export function aiAgentContextSentMessages(
  context: AiAgentContext,
  hiddenIn?: ReadonlySet<string>,
): readonly AiMessage[] {
  const hidden = hiddenIn ?? hiddenIds(context.messages);
  const summaries = summariesOf(context.messages);
  const byId = new Map<string, AiMessage>();
  for (const message of context.messages) {
    if (message.id !== null) {
      byId.set(message.id, message);
    }
  }
  const anchors = new Map<string, string[]>();
  for (const [summaryId, summary] of summaries) {
    const covered = new Set(summary.covers);
    const first = context.messages.find((message) => message.id !== null && covered.has(message.id))?.id ?? null;
    if (first !== null && byId.has(summaryId)) {
      anchors.set(first, [...(anchors.get(first) ?? []), summaryId]);
    }
  }
  const compactions = compactionsOf(context.messages);
  const checkpoints = appliedCheckpoints(context, compactions);
  const shrunk = shrunkResults(compactions);
  for (const [checkpointId, made] of checkpoints) {
    const first = context.messages.find((message) => message.id !== null && made.covers.has(message.id))?.id ?? null;
    if (first !== null) {
      anchors.set(first, [...(anchors.get(first) ?? []), checkpointId]);
    }
  }
  const shown: AiMessage[] = [];
  for (const message of context.messages) {
    for (const summaryId of anchors.get(message.id ?? "") ?? []) {
      if (!hidden.has(summaryId)) {
        shown.push(checkpoints.get(summaryId)?.message ?? (byId.get(summaryId) as AiMessage));
      }
    }
    if (message.id !== null && summaries.has(message.id)) {
      continue;
    }
    if (message.role.sent && !(message.id !== null && hidden.has(message.id))) {
      shown.push(aiMessageForModel(shrunk.size === 0 ? message : cutToolResults(message, shrunk)));
    }
  }
  return compactions.some((one) => one.dedupedSkills) ? dedupeSkillParts(shown) : shown;
}

/** The characters kept of each cut tool result; a later record wins. */
function shrunkResults(compactions: readonly AiContextCompacted[]): ReadonlyMap<string, number> {
  const found = new Map<string, number>();
  for (const one of compactions) {
    for (const id of one.shrunkToolUseIds) {
      found.set(id, one.shrunkKeepChars[id] ?? KEEP_CHARS);
    }
  }
  return found;
}

type AppliedCheckpoint = { readonly covers: ReadonlySet<string>; readonly message: AiMessage; readonly checkpoint: AiCheckpoint };

export type AiSummaryBody = { readonly body: string; readonly kept: readonly { readonly id: string; readonly text: string }[] };

/** The summaries the context shows: the ones in the transcript (AiSummarized) and the checkpoints a record applies, by message id. */
export function aiAgentContextSummaries(context: AiAgentContext): Map<string, AiSummaryBody> {
  const found = new Map<string, AiSummaryBody>(summariesOf(context.messages));
  for (const [id, applied] of appliedCheckpoints(context, compactionsOf(context.messages))) {
    found.set(id, { body: applied.checkpoint.content, kept: applied.checkpoint.kept });
  }
  return found;
}

/** The stored checkpoints an AiContextCompacted record names (and the transcript does not already hold), as the summary messages they stand for. */
function appliedCheckpoints(
  context: AiAgentContext,
  compactions: readonly AiContextCompacted[],
): ReadonlyMap<string, AppliedCheckpoint> {
  const found = new Map<string, AppliedCheckpoint>();
  if (context.availableSummaries.length === 0) {
    return found;
  }
  const byId = new Map(context.availableSummaries.map((one) => [one.id, one]));
  for (const record of compactions) {
    const checkpoint = record.activeSummaryId === null ? undefined : byId.get(record.activeSummaryId);
    if (checkpoint === undefined || record.covers.length === 0) {
      continue;
    }
    const said = checkpoint.kept.map((one) => saidBlock(one.id, one.text));
    const kept = said.length > 0 ? `\n\n${KEPT_LEAD}\n\n${said.join("\n\n")}` : "";
    // A compact block is stored as the model reads it; an older checkpoint holds only its body.
    const content = checkpoint.content.startsWith(SUMMARY_LEAD) ? checkpoint.content : `${SUMMARY_LEAD}\n\n${checkpoint.content}`;
    const message = aiMessageFromText(AiRole.USER, `${content}${kept}`, { id: checkpoint.id });
    found.set(checkpoint.id, { covers: new Set(record.covers), message, checkpoint });
  }
  return found;
}

/** A factor outside this range is noise (a fixed overhead over a small input), not the tokenizer. */
const MAX_TOKEN_FACTOR = 3;
/** The local tokens a sample needs: under this the overhead of the request hides the tokenizer. */
const DELTA_SAMPLE_TOKENS = 500;
const TOTAL_SAMPLE_TOKENS = 2_000;

type UsageSample = { readonly input: number; /** The index of the reply: the call read the messages before it. */ readonly reply: number };

/**
 * How many tokens the provider counts for one locally counted token, at least 1. Taken from the newest two calls
 * with nothing compacted between them, so the fixed overhead of a request cancels; else from the newest call alone.
 */
export function aiAgentContextTokenFactor(context: AiAgentContext, counter: AiTokenCounter = roughTokenCounter): number {
  const segments: UsageSample[][] = [[]];
  let reply = -1;
  for (const [index, message] of context.messages.entries()) {
    if (message.role === AiRole.ASSISTANT) {
      reply = index;
    }
    if (message.role !== STEP) {
      continue;
    }
    if (aiMessageExtensions(message, AiSummarizedExtension).length > 0 || aiMessageExtensions(message, AiContextCompactedExtension).length > 0) {
      segments.push([]);
    }
    for (const { usage } of aiMessageExtensions(message, AiGeneratedExtension)) {
      const input = usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;
      if (input > 0 && reply >= 0) {
        segments.at(-1)!.push({ input, reply });
      }
    }
  }
  const localOf = (sample: UsageSample): number => aiAgentContextCountedTokens({ ...context, messages: context.messages.slice(0, sample.reply) }, counter);
  const bounded = (factor: number): number => Math.min(MAX_TOKEN_FACTOR, Math.max(1, factor));
  for (const samples of segments.toReversed()) {
    const [first, last] = [samples[0], samples.at(-1)];
    if (first === undefined || last === undefined || first === last) {
      continue;
    }
    const local = localOf(last) - localOf(first);
    if (local >= DELTA_SAMPLE_TOKENS) {
      return bounded((last.input - first.input) / local);
    }
  }
  const newest = segments.flat().at(-1);
  if (newest === undefined) {
    return 1;
  }
  const local = localOf(newest);
  return local >= TOTAL_SAMPLE_TOKENS ? bounded(newest.input / local) : 1;
}

/**
 * The input of the next call, in provider tokens: the last reported usage plus the local count of what came after it,
 * or the local count of the whole input after a compaction. Local counts are scaled by the factor the provider showed.
 */
export function aiAgentContextEstimatedTokens(
  context: AiAgentContext,
  counter: AiTokenCounter = roughTokenCounter,
): number {
  const scaled = (local: number): number => Math.ceil(local * aiAgentContextTokenFactor(context, counter));
  let base: number | null = null;
  let after = 0;
  for (const [index, message] of context.messages.entries()) {
    if (message.role !== STEP) {
      continue;
    }
    if (aiMessageExtensions(message, AiSummarizedExtension).length > 0 || aiMessageExtensions(message, AiContextCompactedExtension).length > 0) {
      base = null;
    }
    for (const generated of aiMessageExtensions(message, AiGeneratedExtension)) {
      const used = generated.usage;
      const input = used.inputTokens + used.cacheReadTokens + used.cacheWriteTokens;
      base = input > 0 ? input + used.outputTokens : null;
      after = index + 1;
    }
  }
  if (base === null) {
    return scaled(aiAgentContextCountedTokens(context, counter));
  }
  const hidden = hiddenIds(context.messages);
  const added = context.messages.slice(after).filter((m) => m.role.sent && !(m.id !== null && hidden.has(m.id)));
  return base + (added.length === 0 ? 0 : scaled(counter(added)));
}

/** The input counted here alone, with nothing of what the provider reported: two such counts compare. */
export function aiAgentContextCountedTokens(context: AiAgentContext, counter: AiTokenCounter = roughTokenCounter): number {
  const sent = withRecall(context, aiAgentContextSentMessages(context));
  // Include the same rendered skills, system message and tool definitions
  // as a cold request. Once the provider reports usage it already includes them.
  const system = renderedSystem(context, aiAgentContextSystemParts(context));
  return counter(system === null ? sent : [system, ...sent]) + toolDefinitionTokens(context.tools);
}

/**
 * Appending one message to a context that is valid already: parse the new message, check the conversation rules once on
 * the transcript and once on the turn, and share the old (frozen) messages. The schemas parse every old message again
 * (two parses of the transcript and two of the turn for each appended message, a cost that grows with the square of
 * the length of a turn); a conversation that breaks a rule takes the full parse below, which names the issue.
 */
export function aiAgentContextAppended(context: AiAgentContext, message: AiMessage): AiAgentContext {
  const added = AiMessageSchema.parse(message);
  const messages = Object.freeze([...context.messages, added]);
  const turnMessages = Object.freeze([...context.turn.messages, added]);
  if (
    aiConversationIssue({ system: context.system, messages, tools: context.tools }) === null &&
    aiConversationIssue({ system: null, messages: turnMessages, tools: [] }) === null
  ) {
    return Object.freeze({ ...context, messages, turn: Object.freeze({ ...context.turn, messages: turnMessages }) });
  }
  const turn = AiTurnContextSchema.parse({ ...context.turn, messages: [...context.turn.messages, message] });
  return AiAgentContextSchema.parse({ ...context, messages: [...context.messages, message], turn });
}

export type AiTurnChanges = Partial<Omit<AiTurnContext, "messages">>;

export function aiAgentContextWithTurn(context: AiAgentContext, changes: AiTurnChanges): AiAgentContext {
  if ("messages" in changes) {
    throw new Error("a turn's messages change through appended() or closeOpenToolCalls()");
  }
  const keys = Object.keys(changes) as (keyof typeof TURN_OWN_SHAPE)[];
  if (keys.every((key) => key in TURN_OWN_SHAPE)) {
    // The messages, the settings, the system and the tools are the same objects: only the changed fields need a parse.
    const own = Object.fromEntries(keys.map((key) => [key, TURN_OWN_SHAPE[key].parse(changes[key])]));
    return Object.freeze({ ...context, turn: Object.freeze({ ...context.turn, ...own }) });
  }
  return AiAgentContextSchema.parse({ ...context, turn: AiTurnContextSchema.parse({ ...context.turn, ...changes }) });
}

export function aiAgentContextCloseOpenToolCalls(
  context: AiAgentContext,
  reason: string,
  options: { readonly messageId?: string | null } = {},
): AiAgentContext {
  if (aiMessagesOpenToolUseIds(context.turn.messages).length === 0) {
    return context;
  }
  const closed = aiMessagesCloseOpenToolCalls(context.turn.messages, reason, options);
  const turn = AiTurnContextSchema.parse({ ...context.turn, messages: closed });
  const last = closed[closed.length - 1] as AiMessage;
  return AiAgentContextSchema.parse({ ...context, messages: [...context.messages, last], turn });
}

export function aiAgentContextToContext(
  context: AiAgentContext,
  options: {
    readonly tools?: readonly AiTool[] | null;
    readonly instructions?: string | null;
    readonly resume?: string | null;
    readonly loadedTools?: ReadonlySet<string>;
  } = {},
): ModelInput | AiCallError {
  const hidden = hiddenIds(context.messages);
  let parts: AiSystemPart[];
  try {
    parts = aiAgentContextSystemParts(context, { instructions: options.instructions ?? null, ...(options.loadedTools === undefined ? {} : { loadedTools: options.loadedTools }) });
  } catch (error) {
    if (error instanceof AiPromptError) {
      return invalidContext(error.message);
    }
    throw error;
  }
  const system = renderedSystem(context, parts);
  const sent = resumed(withRecall(context, aiAgentContextSentMessages(context, hidden)), options.resume ?? null);
  const built = ModelInputSchema.safeParse({
    system,
    messages: sent,
    tools: [...(options.tools ?? context.tools)],
    settings: aiContextSettingsForModel(context.settings),
  });
  if (!built.success) {
    return invalidContext(built.error.issues.map((issue) => issue.message).join("; "));
  }
  return built.data;
}

function renderedSystem(context: AiAgentContext, parts: readonly AiSystemPart[]): AiMessage | null {
  const rendered = parts.map((part) => part.text);
  let system = context.system;
  if (rendered.length > 0) {
    const parts = system !== null && aiTextOf(system) ? [aiTextOf(system)] : [];
    const text = [...parts, ...rendered].join("\n\n");
    system = AiMessageSchema.parse({
      id: system?.id ?? null,
      role: AiRole.SYSTEM,
      content: [{ kind: "text", text }],
    });
  }
  return system;
}

export function aiAgentContextSystemParts(context: AiAgentContext, options: { readonly instructions?: string | null; readonly loadedTools?: ReadonlySet<string> } = {}): AiSystemPart[] {
  const parts: AiSystemPart[] = [];
  for (const skill of skillsByName(context.skills)) {
    if (skill.disableModelInvocation || skill.loading === "on_demand") {
      continue;
    }
    parts.push({ kind: ContextKind.Skill, name: skill.name, text: aiSkillRender(skill) });
  }
  const loadedLater = visibleSkills(onDemand(context.skills), options.loadedTools ?? new Set());
  if (loadedLater.length > 0) {
    parts.push({ kind: ContextKind.Skill, name: "available_skills", text: availableSkills(loadedLater) });
  }
  if (options.instructions) {
    parts.push({ kind: ContextKind.Instructions, name: "instructions", text: options.instructions });
  }
  return parts;
}

function aiTextOf(message: AiMessage): string {
  return message.content
    .filter((part) => part.kind === "text")
    .map((part) => part.text)
    .join("\n");
}

function withRecall(context: AiAgentContext, sent: readonly AiMessage[]): readonly AiMessage[] {
  return withSkillsNote(context.messages, withCatalog(context.messages, recalled(context, sent)));
}

function recalled(context: AiAgentContext, sent: readonly AiMessage[]): readonly AiMessage[] {
  const before = new Map<string, AiMessage>();
  let first: AiMessage | null = null;
  for (const message of context.messages) {
    if (message.role === STEP) {
      const record = recalledIn([message]);
      const injected = record !== null && first !== null && first.id !== null ? recallMessage(record, first.id) : null;
      if (injected !== null && first !== null && first.id !== null) {
        before.set(first.id, injected);
      }
    } else if (message.role.sent) {
      first = message;
    }
  }
  if (before.size === 0) {
    return sent;
  }
  return sent.flatMap((message) => {
    const injected = message.id !== null ? before.get(message.id) : undefined;
    return injected !== undefined ? [injected, message] : [message];
  });
}

function resumed(messages: readonly AiMessage[], ending: string | null): readonly AiMessage[] {
  const out: AiMessage[] = [];
  for (const message of messages) {
    const previous = out[out.length - 1];
    if (previous !== undefined && previous.role === AiRole.ASSISTANT && message.role === AiRole.ASSISTANT) {
      out.push(aiMessageFromText(AiRole.USER, RESUME));
    }
    out.push(message);
  }
  const last = out[out.length - 1];
  if (ending && last !== undefined && last.role === AiRole.ASSISTANT) {
    out.push(aiMessageFromText(AiRole.USER, ending));
  }
  return out;
}

function invalidContext(message: string): AiCallError {
  return aiCallError({ kind: AiCallErrorKind.Request, code: AiErrorCode.InvalidContext, message, retryable: false });
}


export type AiInstructionSource = {
  readonly kind: InstructionSourceKind;
  readonly name: string;
  readonly chars: number;
};

export function aiAgentContextInstructionSources(
  context: AiAgentContext,
  options: { readonly agent: string; readonly node: string; readonly instructions?: string | null; readonly loadedTools?: ReadonlySet<string> },
): AiInstructionSource[] {
  const sources: AiInstructionSource[] = [];
  const add = (kind: AiInstructionSource["kind"], name: string, text: string | null): void => {
    if (text) {
      sources.push({ kind, name, chars: text.length });
    }
  };
  add(InstructionSourceKind.AgentSpec, options.agent, context.system !== null ? aiTextOf(context.system) : null);
  for (const skill of skillsByName(context.skills)) {
    if (!skill.disableModelInvocation && skill.loading !== "on_demand") {
      try {
        add(InstructionSourceKind.Skill, skill.name, aiSkillRender(skill));
      } catch {
      }
    }
  }
  const loadedLater = visibleSkills(onDemand(context.skills), options.loadedTools ?? new Set());
  if (loadedLater.length > 0) {
    add(InstructionSourceKind.Skill, "available_skills", availableSkills(loadedLater));
  }
  add(InstructionSourceKind.Harness, options.node, options.instructions ?? null);
  const record = recalledIn(context.turn.messages);
  add(InstructionSourceKind.MemoryRecall, InstructionSourceKind.MemoryRecall, record !== null ? (recallMessage(record) !== null ? recalledText(record.facts) : null) : null);
  return sources;
}
