import { z } from "zod";

import { AiAnswerSchema, AiQuestionAskSchema } from "@agent-harness/core/ask/index";
import {
  AiUsageSchema,
  AiMessageSchema,
  AiRole,
  aiMessageExtensions,
  defineExtension,
  type AiExtension,
  type AiMessage,
} from "@agent-harness/core";
import { AiStopReasonSchema } from "@agent-harness/core/generation/index";
import type { AiUsage } from "@agent-harness/core/generation/index";
import type { AiContent } from "@agent-harness/core/Messages";
import { AiToolErrorSchema } from "../tools/Contract";
import { AiDecimalSchema } from "./Money";
import { AiCatalogSelectedExtension } from "./Catalog";
import { AiMemoryRecalledExtension } from "./Recall";
import type { AiMemoryRecalled } from "./Recall";
import { usageSum } from "./Usage";

/**
 * The `step` role and what it carries: what each node run decided and recorded.
 *
 * A node that has something to record leaves a `step` message: a generation's cost, the tools a pass declares, an
 * approval, a dispatch. A turn reads `user`, `step`, `assistant`, `step`, `tool`, `step`, ... Which node ran, and what it
 * returned, is in the events, not here. Core never sends one to a model (`toChatMessages` skips it), so the loop can record
 * its own facts in the same transcript the model reads, and every node finds what it needs there by content type rather
 * than by asking which node ran:
 *
 * | Kind | Carries | Appended by |
 * |---|---|---|
 * | `AiToolsDeclared` | the tools this pass declares, and those the history used outside the enabled list | `generate` |
 * | `AiGenerated` | a generation's stop reason, usage and model | `generate`, after the answer it describes |
 * | `AiApproval` | one call's approval or denial, and by whom | `ask` |
 * | `AiAnswered` | a person's answer to the questions of one `ask_user_question` call, and the ask | `ask` |
 * | `AiRouted` | where an assistant sent the turn, and the offers it chose from | `assistant_routing` |
 * | `AiPermissionDecided` | a person's yes or no to a permission, and for how long | the harness, through `drive` |
 * | `AiHarnessRun` | what a harness that runs its own loop said of the turn: session, version, models, cost | the harness |
 * | `AiToolDispatched` | one call leaving, its attempt and when | `run tools` |
 * | `AiToolInputModified` | a `pre_tool_use` hook's new input for one call (the model's own stays in its message) | `approval` |
 * | `AiToolErrored` | why one call failed: the kind and `retryable` repair reads | `run tools`, beside the error result |
 * | `AiToolClosed` | a call the turn abandoned, or the executor lost | the closer |
 * | `AiRepairRequested` | the loop asked the model to call a tool again with a corrected input | `run tools` |
 * | `AiToolRepaired` | the corrected call worked: what to leave out of what the model sees | `run tools` |
 * | `AiSummarized` | a summary stands in for these messages: what `toContext` leaves out and where it puts it | `summarize` |
 * | `AiTitled`, `AiClassified`, `AiDecided`, `AiFactsExtracted` | what an operation node found, and what it cost | the operation nodes |
 * | `AiMemoryRecalled` | the facts recalled into the turn (put before its first message), and the judge's cost | `memory_recall` |
 *
 * The state of every call is computed from these and the conversation (`callsOf`), never stored.
 *
 * Each record is an extension: `AiXExtension` is its definition (for `aiMessageExtensions(message, AiXExtension)`),
 * `AiXSchema` its schema and `AiX` its type.
 */
export const STEP: AiRole = AiRole.register("step");

/** The tools this pass declares to the model, and those the history used outside the enabled list. */
export const AiToolsDeclaredExtension = defineExtension("tools_declared", {
  names: z
    .array(z.string())
    .readonly()
    .default(() => []),
  undeclared: z
    .array(z.string())
    .readonly()
    .default(() => []),
});
export const AiToolsDeclaredSchema = AiToolsDeclaredExtension.schema;
export type AiToolsDeclared = z.infer<typeof AiToolsDeclaredSchema>;

/** What the assistant message before it cannot carry: why the model stopped, and what it cost. */
export const AiGeneratedExtension = defineExtension("generated", {
  stopReason: AiStopReasonSchema,
  usage: AiUsageSchema,
  model: z.string().min(1),
  /** The node that made the call: what `BACK` reads to return to the role that asked. */
  node: z.string().nullable().default(null),
  /** The call's price when the agent has a pricer that knows the model: what the budget counts. */
  costUsd: AiDecimalSchema.nullable().default(null),
});
export const AiGeneratedSchema = AiGeneratedExtension.schema;
export type AiGenerated = z.infer<typeof AiGeneratedSchema>;

/**
 * A person's decision on one call, for its exact input. `duration` says how long a yes holds for this tool
 * (`AiApprovalDuration`: left out, for the call alone); `automatic` says nobody was asked: the run allowed it.
 */
export const AiApprovalExtension = defineExtension("approval", {
  toolUseId: z.string().min(1),
  approved: z.boolean(),
  by: z.string().nullable().default(null),
  reason: z.string().nullable().default(null),
  tool: z.string().nullable().default(null),
  duration: z.string().nullable().default(null),
  automatic: z.boolean().default(false),
});
export const AiApprovalSchema = AiApprovalExtension.schema;
export type AiApproval = z.infer<typeof AiApprovalSchema>;

/**
 * A person's answer to the questions of one `ask_user_question` call, with the ask it answers: what shaped the run from
 * here, on the record. A decline is an answer (`answer.outcome`).
 */
export const AiAnsweredExtension = defineExtension("answered", {
  toolUseId: z.string().min(1),
  ask: AiQuestionAskSchema,
  answer: AiAnswerSchema,
});
export const AiAnsweredSchema = AiAnsweredExtension.schema;
export type AiAnswered = z.infer<typeof AiAnsweredSchema>;

/**
 * Where an assistant sent the turn after `source`: the offer it chose (none when it chose nothing valid), the offers it
 * was given, why, and what the call cost. The only thing `assistant_routing` writes.
 */
export const AiRoutedExtension = defineExtension("routed", {
  source: z.string().min(1),
  chosen: z.string().nullable().default(null),
  offered: z
    .array(z.string())
    .readonly()
    .default(() => []),
  reason: z.string().default(""),
  model: z.string().nullable().default(null),
  usage: AiUsageSchema.nullable().default(null),
  /** As `AiGenerated.costUsd`. */
  costUsd: AiDecimalSchema.nullable().default(null),
});
export const AiRoutedSchema = AiRoutedExtension.schema;
export type AiRouted = z.infer<typeof AiRoutedSchema>;

/**
 * A person's decision on one permission: what it was for, and for how long it holds. What the run may do from here is
 * read from these, so a decision is never only an event.
 */
export const AiPermissionDecidedExtension = defineExtension("permission_decided", {
  askId: z.string().min(1),
  capability: z.string().min(1),
  scope: z.string(),
  approved: z.boolean(),
  /** An `AiApprovalDuration`, when it was approved. */
  duration: z.string().nullable().default(null),
  by: z.string().nullable().default(null),
  reason: z.string().nullable().default(null),
});
export const AiPermissionDecidedSchema = AiPermissionDecidedExtension.schema;
export type AiPermissionDecided = z.infer<typeof AiPermissionDecidedSchema>;

/** One call sent to its runtime. A second for the same call is its next attempt. */
export const AiToolDispatchedExtension = defineExtension("tool_dispatched", {
  toolUseId: z.string().min(1),
  attempt: z.number().int().min(1).default(1),
  at: z.date(),
});
export const AiToolDispatchedSchema = AiToolDispatchedExtension.schema;
export type AiToolDispatched = z.infer<typeof AiToolDispatchedSchema>;

/** A `pre_tool_use` hook changed one call's input: what the call carries from here on. The assistant message keeps the model's own. */
export const AiToolInputModifiedExtension = defineExtension("tool_input_modified", {
  toolUseId: z.string().min(1),
  input: z.record(z.string(), z.unknown()),
  by: z.string().nullable().default(null),
});
export const AiToolInputModifiedSchema = AiToolInputModifiedExtension.schema;
export type AiToolInputModified = z.infer<typeof AiToolInputModifiedSchema>;

/** Why one call failed, beside the error result the model reads: what repair and retry decide on. */
export const AiToolErroredExtension = defineExtension("tool_errored", {
  toolUseId: z.string().min(1),
  error: AiToolErrorSchema,
});
export const AiToolErroredSchema = AiToolErroredExtension.schema;
export type AiToolErrored = z.infer<typeof AiToolErroredSchema>;

/** A call that will get no result of its own: the turn abandoned it, or the executor was lost. */
export const AiToolClosedExtension = defineExtension("tool_closed", {
  toolUseId: z.string().min(1),
  reason: z.string(),
  /** The executor's fault; else the turn abandoned it. */
  failed: z.boolean().default(false),
});
export const AiToolClosedSchema = AiToolClosedExtension.schema;
export type AiToolClosed = z.infer<typeof AiToolClosedSchema>;

/**
 * The loop asked the model, in the conversation, to call a tool again with a corrected input: the `user` message
 * `messageId` follows the error results of the failed calls `toolUseIds` (of tools `tools`). `attempt` counts the rounds
 * of one chain. `chain` is the ids of every message of the failed attempts so far, this one's and the earlier ones', to
 * leave out once a corrected call works; it is empty when the failed batch held anything but input failures, since an
 * assistant message is hidden whole or not at all.
 */
export const AiRepairRequestedExtension = defineExtension("repair_requested", {
  messageId: z.string().min(1),
  toolUseIds: z.array(z.string()).min(1).readonly(),
  tools: z.array(z.string()).min(1).readonly(),
  attempt: z.number().int().min(1).default(1),
  chain: z
    .array(z.string())
    .readonly()
    .default(() => []),
});
export const AiRepairRequestedSchema = AiRepairRequestedExtension.schema;
export type AiRepairRequested = z.infer<typeof AiRepairRequestedSchema>;

/**
 * A corrected call worked: the calls `by` repaired the failed calls `failed`. `hides` are the messages of the failed
 * attempts, which `toContext` leaves out from here on; the transcript and the events keep them.
 */
export const AiToolRepairedExtension = defineExtension("tool_repaired", {
  failed: z.array(z.string()).min(1).readonly(),
  by: z.array(z.string()).min(1).readonly(),
  hides: z
    .array(z.string())
    .readonly()
    .default(() => []),
});
export const AiToolRepairedSchema = AiToolRepairedExtension.schema;
export type AiToolRepaired = z.infer<typeof AiToolRepairedSchema>;

/**
 * What a harness that runs its own loop said of the turn, as it said it: its own session (`sessionId`, to take it up
 * again), its version, the models it reports it used (a CLI may call a small model of its own beside the one asked for),
 * where it ran (`route`), its own count of turns, and the vendor's cost. `costUsd` is information, never spend: the budget
 * counts what `AiGenerated` records.
 */
export const AiHarnessRunExtension = defineExtension("harness_run", {
  harness: z.string().min(1),
  sessionId: z.string().nullable().default(null),
  version: z.string().nullable().default(null),
  models: z
    .array(z.string())
    .readonly()
    .default(() => []),
  route: z.string().nullable().default(null),
  turns: z.number().int().nullable().default(null),
  costUsd: AiDecimalSchema.nullable().default(null),
});
export const AiHarnessRunSchema = AiHarnessRunExtension.schema;
export type AiHarnessRun = z.infer<typeof AiHarnessRunSchema>;

/** The conversation's title, as the `title` node `node` made it, and what it cost. */
export const AiTitledExtension = defineExtension("titled", {
  node: z.string().min(1),
  text: z.string().min(1),
  address: z.string().min(1),
  usage: AiUsageSchema,
});
export const AiTitledSchema = AiTitledExtension.schema;
export type AiTitled = z.infer<typeof AiTitledSchema>;

/** The label a `classify` node chose, and why: what a route reads (`labelIs`). */
export const AiClassifiedExtension = defineExtension("classified", {
  node: z.string().min(1),
  label: z.string().min(1),
  reason: z.string().default(""),
  address: z.string().min(1),
  usage: AiUsageSchema,
});
export const AiClassifiedSchema = AiClassifiedExtension.schema;
export type AiClassified = z.infer<typeof AiClassifiedSchema>;

/** The yes or no a `decide` node reached, and why: what a route reads (`decidedYes`). */
export const AiDecidedExtension = defineExtension("decided", {
  node: z.string().min(1),
  yes: z.boolean(),
  reason: z.string().default(""),
  address: z.string().min(1),
  usage: AiUsageSchema,
});
export const AiDecidedSchema = AiDecidedExtension.schema;
export type AiDecided = z.infer<typeof AiDecidedSchema>;

export const AiFactRecordSchema = z
  .strictObject({
    kind: z.string().min(1),
    text: z.string().min(1),
    fromMessages: z.array(z.string()).min(1).readonly(),
    /** The topic tags the model proposed (normalised); a record from before tags has none. */
    tags: z
      .array(z.string())
      .readonly()
      .default(() => []),
  })
  .readonly();

/** What a `fact_extraction` node found worth keeping (possibly nothing), for whoever stores it. */
export const AiFactsExtractedExtension = defineExtension("facts_extracted", {
  node: z.string().min(1),
  items: z
    .array(AiFactRecordSchema)
    .readonly()
    .default(() => []),
  address: z.string().min(1),
  usage: AiUsageSchema,
});
export const AiFactsExtractedSchema = AiFactsExtractedExtension.schema;
export type AiFactsExtracted = z.infer<typeof AiFactsExtractedSchema>;

/**
 * What a `turn_summary` node wrote of the turn: one short text, for search, kept by whoever stores it. It does not stand in
 * for any message (`AiSummarized` does that).
 */
export const AiTurnSummarizedExtension = defineExtension("turn_summarized", {
  node: z.string().min(1),
  text: z.string().min(1),
  address: z.string().min(1),
  usage: AiUsageSchema,
});
export const AiTurnSummarizedSchema = AiTurnSummarizedExtension.schema;
export type AiTurnSummarized = z.infer<typeof AiTurnSummarizedSchema>;

/**
 * A summary (the `user` message `summaryMessageId`) stands in for the messages `covers`: `toContext` leaves them out and
 * puts the summary where the first of them was. The transcript keeps every message, so ids, events and the audit trail do
 * not change; only what a model is sent shrinks. `leftOut` is what the summary says it dropped.
 */
export const AiSummarizedExtension = defineExtension("summarized", {
  node: z.string().min(1),
  summaryMessageId: z.string().min(1),
  covers: z.array(z.string()).min(1).readonly(),
  // What the summary says, without its lead and without the kept messages: what the NEXT compaction carries forward as the
  // previous summary, read here and never cut out of the summary message's text.
  body: z.string().default(""),
  leftOut: z.string().default(""),
  // The user messages copied word for word after the summary (in the summary message's text), the ones the model named that
  // did not fit the budget, and whether the summary text stayed over its budget after the one request to tighten it.
  keptMessages: z.array(z.string()).readonly().default(() => []),
  skippedMessages: z.array(z.string()).readonly().default(() => []),
  // The same messages with their text, as copied: what the NEXT compaction offers the model for selection again (it reads
  // them here, never from the summary message's text). Absent on records written before carry-over.
  kept: z
    .array(z.object({ id: z.string().min(1), text: z.string() }).readonly())
    .readonly()
    .default(() => []),
  overBudget: z.boolean().default(false),
  address: z.string().min(1),
  usage: AiUsageSchema,
});
export const AiSummarizedSchema = AiSummarizedExtension.schema;
export type AiSummarized = z.infer<typeof AiSummarizedSchema>;

/**
 * A `summarize` node tried and failed: it does not try again in this turn (every model call of a long tool loop would
 * otherwise pay for another failing call), and the next turn tries afresh.
 */
export const AiSummaryFailedExtension = defineExtension("summary_failed", {
  node: z.string().min(1),
  code: z.string(),
  message: z.string().default(""),
});
export const AiSummaryFailedSchema = AiSummaryFailedExtension.schema;
export type AiSummaryFailed = z.infer<typeof AiSummaryFailedSchema>;

/** The definition of an extension: what `aiMessageExtensions` and `latest` read a message by. */
export type Definition<T extends AiExtension> = { readonly is: (part: AiContent) => part is T };

/** The statements every `fact_extraction` of a conversation already found, in order: what a new one must not repeat. */
export function knownFacts(messages: Iterable<AiMessage>): string[] {
  const found: string[] = [];
  for (const message of messages) {
    if (message.role === STEP) {
      for (const record of aiMessageExtensions(message, AiFactsExtractedExtension)) {
        found.push(...record.items.map((item) => item.text));
      }
    }
  }
  return found;
}

/** The recall record among `messages` (give it a turn's own), or `null` while the turn recalled nothing. */
export function recalledIn(messages: Iterable<AiMessage>): AiMemoryRecalled | null {
  return latest(messages, AiMemoryRecalledExtension);
}

/** The latest title on the record, or `null` while the conversation has none. */
export function titled(messages: Iterable<AiMessage>): AiTitled | null {
  return latest(messages, AiTitledExtension);
}

/** What each operation node on the record cost, in order. */
export function operationUsages(messages: Iterable<AiMessage>): AiUsage[] {
  const kinds = [
    AiTitledExtension,
    AiClassifiedExtension,
    AiDecidedExtension,
    AiFactsExtractedExtension,
    AiTurnSummarizedExtension,
    AiSummarizedExtension,
    AiMemoryRecalledExtension,
    AiCatalogSelectedExtension,
  ] as const;
  const used: AiUsage[] = [];
  for (const message of messages) {
    if (message.role !== STEP) {
      continue;
    }
    for (const kind of kinds) {
      for (const part of aiMessageExtensions(message, kind as Definition<AiExtension & { usage: AiUsage }>)) {
        used.push(part.usage);
      }
    }
  }
  return used;
}

/**
 * What a conversation's model calls (and its operations) used, summed by whom they were for: the `caller` of the `step`
 * message that records each one (`null`: unattributed). The same sums split a shared conversation's cost.
 */
export function usageByCaller(messages: Iterable<AiMessage>): Map<string | null, AiUsage> {
  const totals = new Map<string | null, AiUsage>();
  for (const message of messages) {
    if (message.role !== STEP) {
      continue;
    }
    const used: AiUsage[] = aiMessageExtensions(message, AiGeneratedExtension).map((generated) => generated.usage);
    for (const routed of aiMessageExtensions(message, AiRoutedExtension)) {
      if (routed.usage !== null) {
        used.push(routed.usage);
      }
    }
    used.push(...operationUsages([message]));
    const key = message.caller?.id ?? null;
    for (const usage of used) {
      const have = totals.get(key);
      totals.set(key, have === undefined ? usage : usageSum(have, usage));
    }
  }
  return totals;
}

/** The ids of the messages left out of what the model sees: the failed attempts a repair replaced, and what a summary stands for. */
export function hiddenIds(messages: Iterable<AiMessage>): ReadonlySet<string> {
  const found = new Set<string>();
  for (const message of messages) {
    if (message.role === STEP) {
      for (const repair of aiMessageExtensions(message, AiToolRepairedExtension)) {
        repair.hides.forEach((id) => found.add(id));
      }
      for (const summary of aiMessageExtensions(message, AiSummarizedExtension)) {
        summary.covers.forEach((id) => found.add(id));
      }
    }
  }
  return found;
}

/** Every summary on the record, by the id of the message that holds its text. */
export function summariesOf(messages: Iterable<AiMessage>): Map<string, AiSummarized> {
  const found = new Map<string, AiSummarized>();
  for (const message of messages) {
    if (message.role === STEP) {
      for (const summary of aiMessageExtensions(message, AiSummarizedExtension)) {
        found.set(summary.summaryMessageId, summary);
      }
    }
  }
  return found;
}

/**
 * The repair request the assistant message `assistantId` answers: the one whose message is the last that is sent before
 * it. `null` when it answers anything else.
 */
export function requestAnsweredBy(messages: readonly AiMessage[], assistantId: string): AiRepairRequested | null {
  const index = messages.findIndex((message) => message.id === assistantId);
  if (index < 0) {
    return null;
  }
  const before = messages
    .slice(0, index)
    .reverse()
    .find((message) => message.role.sent);
  if (before === undefined || before.id === null) {
    return null;
  }
  for (const message of messages) {
    if (message.role === STEP) {
      for (const requested of aiMessageExtensions(message, AiRepairRequestedExtension)) {
        if (requested.messageId === before.id) {
          return requested;
        }
      }
    }
  }
  return null;
}

/**
 * The approval that still covers `tool`, or `null`: a yes given for the session, anywhere in the conversation, or for the
 * turn, in this turn's messages. The latest one wins. It is read from the record, so it holds across `context`. An approval
 * is its giver's: with a `callerId` only that person's yes counts (the latest of theirs wins); with none, a run that has no
 * caller, any does.
 */
export function standingApproval(
  messages: readonly AiMessage[],
  turn: readonly AiMessage[],
  tool: string,
  callerId: string | null = null,
): AiApproval | null {
  let found: AiApproval | null = null;
  const firstOfTurn = messages.length - turn.length; // the turn is the end of the transcript
  for (const [index, message] of messages.entries()) {
    if (message.role !== STEP) {
      continue;
    }
    for (const approval of aiMessageExtensions(message, AiApprovalExtension)) {
      if (!approval.approved || approval.tool !== tool) {
        continue;
      }
      if (callerId !== null && approval.by !== callerId) {
        continue;
      }
      if (approval.duration === "session" || (approval.duration === "turn" && index >= firstOfTurn)) {
        found = approval;
      }
    }
  }
  return found;
}

/** A `step` message of `parts`. */
export function stepMessage(parts: Iterable<AiContent>, options: { readonly id?: string | null } = {}): AiMessage {
  return AiMessageSchema.parse({ id: options.id ?? null, role: STEP, content: [...parts] });
}

/** The last part of the extension `kind` in `messages`, or `null`. */
export function latest<T extends AiExtension>(messages: Iterable<AiMessage>, kind: Definition<T>): T | null {
  let found: T | null = null;
  for (const message of messages) {
    if (message.role === STEP) {
      for (const part of aiMessageExtensions(message, kind)) {
        found = part;
      }
    }
  }
  return found;
}
