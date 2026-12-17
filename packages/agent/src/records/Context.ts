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
  AiErrorCode,
} from "@agent-harness/core";
import { AiCallErrorKind } from "@agent-harness/core/Errors";
import { aiCallError, aiMessagesCloseOpenToolCalls, aiMessagesOpenToolUseIds } from "@agent-harness/core/generation/index";
import type { AiUsage } from "@agent-harness/core/generation/index";
import { aiMessageWithId } from "@agent-harness/core/Messages";
import { AiPromptError } from "@agent-harness/core/Prompt";
import type { AiTokenCounter } from "@agent-harness/core/Tokens";
import type { AiTool } from "@agent-harness/core/ToolDefinition";
import { InstructionSourceKind } from "../hooks/events/InstructionsLoaded";
import { aiSkillRender, aiSkillRendersWithoutInputs, AiSkillSchema } from "../skills/Skill";
import type { AiToolCall } from "../tools/Call";
import { availableSkills, onDemand, skillsByName } from "../SkillsTool";
import { callsOf } from "./Calls";
import { withCatalog, withSkillsNote } from "./Catalog";
import { STEP, AiGeneratedExtension, AiSummarizedExtension, hiddenIds, recalledIn, summariesOf } from "./Messages";
import { AiDecimalSchema, decimalAdd } from "./Money";
import { AiRecallSchema, recallMessage, recalledText } from "./Recall";
import { ModelInputSchema } from "./ModelInput";
import type { ModelInput } from "./ModelInput";
import { AiContextSettingsSchema, aiContextSettingsForModel } from "./Settings";
import { ZERO_USAGE, usageSum, usageTotal } from "./Usage";

/**
 * The loop's values: the agent context, the turn inside it, what the turn spent, and what it may.
 *
 * Both contexts carry what a `ModelInput` does (the same `system`, `messages`, `tools` and `settings`, held to the same rules),
 * and both pin the kind of call to text. `AiAgentContext.messages` is the whole transcript, history then the turn;
 * `AiTurnContext.messages` is what this run appended, from the user message that started it. The turn is therefore stored
 * twice, and the duplication is made impossible to get wrong rather than removed: the agent context refuses a turn that is
 * not the suffix of its transcript, and `aiAgentContextAppended` is the one way to add a message to both.
 *
 * Every change builds a new value through its schema, so every validator runs on it.
 */

/** Sent to a pass that would start on an assistant message: not every model prefills. */
export const RESUME = "Continue.";

/** Which allowance ran out, when a turn ends `exhausted`. */
export const AiBudgetDimension = {
  Steps: "steps",
  Tokens: "tokens",
  Cost: "cost",
  Seconds: "seconds",
} as const;
export type AiBudgetDimension = (typeof AiBudgetDimension)[keyof typeof AiBudgetDimension];
export const AiBudgetDimensionSchema = z.enum(AiBudgetDimension);

/**
 * What the loop may spend. Read by the graph before each model call, never sent to a provider. A group of settings: a
 * layer sets some of its fields (`AiLoopBudgetPatchSchema`, in `AgentConfig.ts`), and `null` is a value here, "no limit". Every limit starts as
 * no limit: a stuck agent goes on until a person presses Stop, so a person or an agent file sets the limits it wants.
 *
 * `maxSeconds` bounds the time a process holds the turn: the turn's age less the time it waited for a person to answer an
 * approval or a question (`AiTurnSpend.heldMs`). Waiting on a person is not spending.
 */
export const AI_LOOP_BUDGET_DEFAULTS: {
  readonly maxSteps: number | null;
  readonly maxTotalTokens: number | null;
  readonly maxSeconds: number | null;
  readonly maxCostUsd: number | null;
  readonly maxOperationTokens: number | null;
  readonly countCachedTokens: boolean;
} = {
  // every limit is off until a person or an agent file sets it: `null` is the typed value "no limit"
  maxSteps: null,
  maxTotalTokens: null,
  maxSeconds: null,
  maxCostUsd: null,
  maxOperationTokens: null,
  countCachedTokens: false,
};

export const AiLoopBudgetSchema = z
  .strictObject({
    /** `null`: no limit on steps. */
    maxSteps: z.number().int().min(1).nullable().default(AI_LOOP_BUDGET_DEFAULTS.maxSteps),
    /** `null`: no limit on tokens. */
    maxTotalTokens: z.number().int().min(1).nullable().default(AI_LOOP_BUDGET_DEFAULTS.maxTotalTokens),
    /** `null`: no limit on the time the turn is held. */
    maxSeconds: z.number().gt(0).nullable().default(AI_LOOP_BUDGET_DEFAULTS.maxSeconds),
    /**
     * What the turn's priced calls may cost; needs a pricer (`AiAgent({ pricer })`), and an unpriced call counts nothing.
     */
    maxCostUsd: z.number().gt(0).nullable().default(null),
    /** What the side calls (title, summary ...) may use in a turn. */
    maxOperationTokens: z.number().int().min(1).nullable().default(null),
    /**
     * Whether cache reads and writes count against `maxTotalTokens`. Off: only input and output do, as a session's
     * `limits.maxTotalTokens` counts; each pass of a long turn reads the conversation again from the cache (a 54-call
     * coding turn read ~5M tokens), so counting it caps the turn by its length, not its work. Every token is still in the
     * turn's usage and its cost either way.
     */
    countCachedTokens: z.boolean().default(false),
  })
  .readonly();
export type AiLoopBudget = z.infer<typeof AiLoopBudgetSchema>;

/**
 * What one run consumed: `AiLoopBudget`'s counterpart, dimension for dimension. Repair counts in `usage` but not in
 * `steps`. `costUsd` is the priced calls' cost (`AiGenerated.costUsd`), a decimal string; `null` while no call was priced.
 */
export const AiTurnSpendSchema = z
  .strictObject({
    usage: AiUsageSchema.default(() => ZERO_USAGE),
    steps: z.number().int().min(0).default(0),
    toolCalls: z.number().int().min(0).default(0),
    /** The time a process held the turn: what a person's wait is not part of. */
    elapsedMs: z.number().int().min(0).default(0),
    /** The time the turn waited for a person (an approval, a question). */
    heldMs: z.number().int().min(0).default(0),
    costUsd: AiDecimalSchema.nullable().default(null),
    /** What the operation nodes (title, classify ...) used: beside `usage`, and not counted in the budget. */
    operations: AiUsageSchema.default(() => ZERO_USAGE),
  })
  .readonly();
export type AiTurnSpend = z.infer<typeof AiTurnSpendSchema>;

/** Every token the model calls processed, cache reads and writes included. */
export function aiTurnSpendTotalTokens(spend: AiTurnSpend): number {
  return usageTotal(spend.usage);
}

/**
 * What `budget.maxTotalTokens` is checked against: input and output, and the cache's reads and writes only when the budget
 * counts them (`countCachedTokens`).
 */
export function aiTurnSpendBudgetedTokens(spend: AiTurnSpend, budget: AiLoopBudget): number {
  if (budget.countCachedTokens) {
    return aiTurnSpendTotalTokens(spend);
  }
  return spend.usage.inputTokens + spend.usage.outputTokens;
}

/** This spend plus one model call's usage, a repair's included, and its cost (a decimal string) when it was priced. */
export function aiTurnSpendWithUsage(spend: AiTurnSpend, usage: AiUsage, costUsd: string | null = null): AiTurnSpend {
  const summed = usageSum(spend.usage, usage);
  if (costUsd === null) {
    return AiTurnSpendSchema.parse({ ...spend, usage: summed });
  }
  return AiTurnSpendSchema.parse({ ...spend, usage: summed, costUsd: decimalAdd(spend.costUsd ?? "0", costUsd) });
}

/** Every token the operation nodes processed this turn: what `maxOperationTokens` is checked against. */
export function aiTurnSpendOperationsTokens(spend: AiTurnSpend): number {
  return usageTotal(spend.operations);
}

/** This spend plus one operation's usage, kept apart from the turn's own. */
export function aiTurnSpendWithOperation(spend: AiTurnSpend, usage: AiUsage): AiTurnSpend {
  return AiTurnSpendSchema.parse({ ...spend, operations: usageSum(spend.operations, usage) });
}

/** This spend one pass further: `build context` was entered again. */
export function aiTurnSpendWithStep(spend: AiTurnSpend): AiTurnSpend {
  return AiTurnSpendSchema.parse({ ...spend, steps: spend.steps + 1 });
}

/** This spend with `dispatched` more tool dispatches. */
export function aiTurnSpendWithToolCalls(spend: AiTurnSpend, dispatched: number): AiTurnSpend {
  return AiTurnSpendSchema.parse({ ...spend, toolCalls: spend.toolCalls + dispatched });
}

/** This spend with the time a process has held the turn. */
export function aiTurnSpendWithElapsed(spend: AiTurnSpend, elapsedMs: number): AiTurnSpend {
  return AiTurnSpendSchema.parse({ ...spend, elapsedMs });
}

/** This spend plus time spent waiting for a person: it does not count against `maxSeconds`. */
export function aiTurnSpendWithHeld(spend: AiTurnSpend, heldMs: number): AiTurnSpend {
  return AiTurnSpendSchema.parse({ ...spend, heldMs: spend.heldMs + heldMs });
}

// ── the contexts ────────────────────────────────────────────────────────────────

/** The fields every context has (`ModelInput`'s), with the agent's own settings. */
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

/** Whatever core's rules for a conversation (`aiConversationIssue`, through `ModelInputSchema`) refuse about these fields, as issues on the value that carries them. */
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

/**
 * A context scoped to one run: its `messages` start with the user message that began it. It carries no `system` and no
 * `tools`: those are the agent context's.
 */
export const AiTurnContextSchema = z
  .strictObject({
    ...CONTEXT_SHAPE,
    turnId: z.string().min(1),
    /** Who asked: an approval is by them, and what runs unasked is a person's decision. */
    caller: AiCallerSchema.nullable().default(null),
    spend: AiTurnSpendSchema.default(() => AiTurnSpendSchema.parse({})),
    startedAt: z.date(),
    /** The facts its host found for it (`Recall.ts`): a record the `memory_recall` node reads, never sent. */
    recall: AiRecallSchema.nullable().default(null),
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

/**
 * Which model call the turn is on: how many have started. The graph counts one as a node that `spends` begins, in
 * `spend.steps`, so the step and the budget's count are one number and cannot disagree.
 */
export function aiTurnContextStep(turn: AiTurnContext): number {
  return turn.spend.steps;
}

/** `messages` with an id on each: the one it has, else one drawn. Naming twice changes nothing, so every place a history
 * enters can do it and a message of a transcript is never without one. */
export function named(messages: readonly AiMessage[], ids: () => string): readonly AiMessage[] {
  return messages.map((message) => (message.id !== null ? message : aiMessageWithId(message, ids())));
}

/**
 * A context whose skills are still unrendered, plus the turn in flight and the allowance. `tools` is the enabled
 * list: the tools this agent may call. `aiAgentContextToContext` gives the `ModelInput` a model is sent.
 */
export const AiAgentContextSchema = z
  .strictObject({
    ...CONTEXT_SHAPE,
    /** Given by whoever owns the conversation. */
    conversationId: z.string().min(1).nullable().default(null),
    skills: z
      .array(AiSkillSchema)
      .readonly()
      .default(() => []),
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

/** Every call of the turn's latest batch, computed from its messages: never stored. */
export function aiAgentContextCalls(context: AiAgentContext): readonly AiToolCall[] {
  return callsOf(context.turn.messages, { step: aiTurnContextStep(context.turn) });
}

/**
 * What the model is shown, in order: the sent messages not hidden, and each summary where the first message it stands in
 * for was (it is appended last, but it reads first). A summary a later summary covers is not shown.
 */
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
  const shown: AiMessage[] = [];
  for (const message of context.messages) {
    // a summary's anchor may be another summary: emit first
    for (const summaryId of anchors.get(message.id ?? "") ?? []) {
      if (!hidden.has(summaryId)) {
        shown.push(byId.get(summaryId) as AiMessage);
      }
    }
    if (message.id !== null && summaries.has(message.id)) {
      continue; // placed at its anchor
    }
    if (message.role.sent && !(message.id !== null && hidden.has(message.id))) {
      // the line typed for a prompt command is for the person; the model reads the command's expansion in its place
      shown.push(aiMessageForModel(message));
    }
  }
  return shown;
}

/**
 * About how many tokens the model would be sent. The provider's own count is the base: the input and output of the latest
 * model call, if no summary came after it (a summary makes it stale); then what was appended since is counted roughly,
 * by `counter` (core `Tokens`). With no usable count (a new conversation, a history from `contextFrom`) all of it is rough. A
 * trigger, not an invoice: a caller with a real tokenizer gives `Summarize` its own `counter`.
 */
export function aiAgentContextEstimatedTokens(
  context: AiAgentContext,
  counter: AiTokenCounter = roughTokenCounter,
): number {
  let base: number | null = null;
  let after = 0;
  for (const [index, message] of context.messages.entries()) {
    if (message.role !== STEP) {
      continue;
    }
    if (aiMessageExtensions(message, AiSummarizedExtension).length > 0) {
      base = null;
    }
    for (const generated of aiMessageExtensions(message, AiGeneratedExtension)) {
      const used = generated.usage;
      base = used.inputTokens + used.cacheReadTokens + used.cacheWriteTokens + used.outputTokens;
      after = index + 1;
    }
  }
  if (base === null) {
    // what the model is sent, recalled facts included
    return counter(withRecall(context, aiAgentContextSentMessages(context)));
  }
  const hidden = hiddenIds(context.messages);
  return (
    base +
    counter(context.messages.slice(after).filter((m) => m.role.sent && !(m.id !== null && hidden.has(m.id))))
  );
}

/** This context with `message` at the end of the transcript and of the turn. */
export function aiAgentContextAppended(context: AiAgentContext, message: AiMessage): AiAgentContext {
  const turn = AiTurnContextSchema.parse({ ...context.turn, messages: [...context.turn.messages, message] });
  return AiAgentContextSchema.parse({ ...context, messages: [...context.messages, message], turn });
}

/** The turn's fields a change may set: everything but its messages, which only `appended` and `closeOpenToolCalls` move. */
export type AiTurnChanges = Partial<Omit<AiTurnContext, "messages">>;

/** This context with the turn's `spend` or other fields changed, never its messages. */
export function aiAgentContextWithTurn(context: AiAgentContext, changes: AiTurnChanges): AiAgentContext {
  if ("messages" in changes) {
    throw new Error("a turn's messages change through appended() or closeOpenToolCalls()");
  }
  return AiAgentContextSchema.parse({ ...context, turn: AiTurnContextSchema.parse({ ...context.turn, ...changes }) });
}

/**
 * Every open call answered by an error `tool_result`, on the transcript and the turn at once. Core's version would append
 * to the transcript alone, which the schema refuses. The same context when nothing is open.
 */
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

/**
 * The `ModelInput` a model is sent: its sent messages only, every skill rendered into the system message after the
 * agent's own text, and `tools` declared (the enabled list when not given). A value that will not build is refused, as the
 * client refuses: `AiCallError(kind=request, code="invalid_context")`, returned, never thrown. `instructions` are one
 * call's own, a role's, added to the system message after the skills and kept out of the context itself. `resume` is the
 * one `user` line a model needs when the conversation would otherwise end on its own message (a role picking up where
 * another stopped): not every model takes a prefill. It is never part of the transcript, so `RESUME` is put back between
 * every two assistant messages the history holds (a `max_tokens` pass and the pass after it), on every call, `resume` or
 * not: each request then extends the one before it, and a binding that joins same-role messages (Converse) never merges a
 * later pass's signed reasoning into an earlier one's, which Bedrock rejects.
 */
export function aiAgentContextToContext(
  context: AiAgentContext,
  options: {
    readonly tools?: readonly AiTool[] | null;
    readonly instructions?: string | null;
    readonly resume?: string | null;
  } = {},
): ModelInput | AiCallError {
  // failed attempts a repair replaced: in the transcript, not sent
  const hidden = hiddenIds(context.messages);
  let parts: AiSystemPart[];
  try {
    parts = aiAgentContextSystemParts(context, { instructions: options.instructions ?? null });
  } catch (error) {
    if (error instanceof AiPromptError) {
      return invalidContext(error.message);
    }
    throw error;
  }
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

/**
 * The named pieces `aiAgentContextToContext` appends to the system text, in order: each skill that is rendered (by its name), the
 * list of the skills loaded on demand (`available_skills`) and the role's `instructions`. The agent's own system text is not here: it
 * is the rest of the system message. Throws `AiPromptError` for a skill that cannot be rendered.
 */
export function aiAgentContextSystemParts(context: AiAgentContext, options: { readonly instructions?: string | null } = {}): AiSystemPart[] {
  const parts: AiSystemPart[] = [];
  for (const skill of skillsByName(context.skills)) {
    // listed below, loaded by the `skills` tool
    if (skill.disableModelInvocation || skill.loading === "on_demand") {
      continue;
    }
    parts.push({ kind: ContextKind.Skill, name: skill.name, text: aiSkillRender(skill) });
  }
  const loadedLater = onDemand(context.skills);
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

/**
 * `sent` with the facts every turn recalled, each as the one `user` message it was injected as, right before that turn's
 * first message. The record is a step message the turn stored (not a sent message, so a transcript never shows it); the
 * injected message is built from it each time, so a later turn's request holds the same bytes at the same place as the one
 * the turn was answered from, and the cached prefix runs through it. A turn the history no longer holds (a window cut, a
 * summary covering its first message) has no message to anchor on, and its recall goes with it.
 */
function withRecall(context: AiAgentContext, sent: readonly AiMessage[]): readonly AiMessage[] {
  return withSkillsNote(context.messages, withCatalog(context.messages, recalled(context, sent)));
}

function recalled(context: AiAgentContext, sent: readonly AiMessage[]): readonly AiMessage[] {
  const before = new Map<string, AiMessage>();
  // the recall node runs before the turn's first model call: the sent message just before a record is the turn's first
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

/**
 * `messages` with a `RESUME` user line between every two assistant messages, and `ending` after the last one when it is an
 * assistant's: what each pass was sent when it ran, since `generate` sends one to a pass that would start on an assistant
 * message.
 */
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


/** One piece of the instructions a turn's context holds: where it is from, what it is called, how many characters. */
export type AiInstructionSource = {
  readonly kind: InstructionSourceKind;
  readonly name: string;
  readonly chars: number;
};

/**
 * What `aiAgentContextToContext` assembles into the system text and the recall message, as counts, never text: the agent's
 * own `system`, each skill (a rendered one by its text, the on-demand list as `available_skills`), a role's `instructions`
 * (`node`) and the recalled facts. A source that adds nothing is left out.
 */
export function aiAgentContextInstructionSources(
  context: AiAgentContext,
  options: { readonly agent: string; readonly node: string; readonly instructions?: string | null },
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
        // an unrenderable skill is the context's own refusal
      }
    }
  }
  const loadedLater = onDemand(context.skills);
  if (loadedLater.length > 0) {
    add(InstructionSourceKind.Skill, "available_skills", availableSkills(loadedLater));
  }
  add(InstructionSourceKind.Harness, options.node, options.instructions ?? null);
  const record = recalledIn(context.turn.messages);
  add(InstructionSourceKind.MemoryRecall, InstructionSourceKind.MemoryRecall, record !== null ? (recallMessage(record) !== null ? recalledText(record.facts) : null) : null);
  return sources;
}
