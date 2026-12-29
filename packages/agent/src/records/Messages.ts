import { z } from "zod";

import {
  AiAnswerSchema,
  AiQuestionAskSchema,
  AiUsageSchema,
  AiMessageSchema,
  AiRole,
  aiMessageExtensions,
  defineExtension,
  type AiExtension,
  type AiMessage,
} from "@agent-harness/core/Authoring";
import { AiDispatchedRequestSchema } from "@agent-harness/core/Authoring";
import { AiStopReasonSchema } from "@agent-harness/core/Authoring";
import type { AiUsage } from "@agent-harness/core/Authoring";
import type { AiContent } from "@agent-harness/core/Authoring";
import { CONTEXT_COMPACTED_EXTENSION, REPAIR_REQUESTED_EXTENSION, SUMMARIZED_EXTENSION, SUMMARY_FAILED_EXTENSION, WORK_BOUNDARY_EXTENSION } from "@agent-harness/protocol/TranscriptMessages";
import { AiToolErrorSchema } from "../tools/Contract";
import { AiDecimalSchema } from "./Money";
import { AiCatalogSelectedExtension } from "./Catalog";
import { AiMemoryRecalledExtension } from "./Recall";
import type { AiMemoryRecalled } from "./Recall";
import { usageSum } from "./Usage";

export const STEP: AiRole = AiRole.register("step");

/** Presentation order at an accepted steer; the actual user message still follows safe tool pairing. */
export const AiWorkBoundaryExtension = defineExtension(WORK_BOUNDARY_EXTENSION, {
  message: AiMessageSchema,
  progress: AiMessageSchema.nullable(),
});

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

export const AiGeneratedExtension = defineExtension("generated", {
  dispatchedRequest: AiDispatchedRequestSchema.nullable().default(null),
  stopReason: AiStopReasonSchema,
  usage: AiUsageSchema,
  model: z.string().min(1),
  node: z.string().nullable().default(null),
  costUsd: AiDecimalSchema.nullable().default(null),
});
export const AiGeneratedSchema = AiGeneratedExtension.schema;
export type AiGenerated = z.infer<typeof AiGeneratedSchema>;

export const AiApprovalExtension = defineExtension("approval", {
  toolUseId: z.string().min(1),
  approved: z.boolean(),
  by: z.string().nullable().default(null),
  reason: z.string().nullable().default(null),
  code: z.string().nullable().default(null),
  tool: z.string().nullable().default(null),
  duration: z.string().nullable().default(null),
  automatic: z.boolean().default(false),
});
export const AiApprovalSchema = AiApprovalExtension.schema;
export type AiApproval = z.infer<typeof AiApprovalSchema>;

export const AiAnsweredExtension = defineExtension("answered", {
  toolUseId: z.string().min(1),
  ask: AiQuestionAskSchema,
  answer: AiAnswerSchema,
});
export const AiAnsweredSchema = AiAnsweredExtension.schema;
export type AiAnswered = z.infer<typeof AiAnsweredSchema>;

export const AiAskExpiredExtension = defineExtension("ask_expired", {
  toolUseId: z.string().min(1),
  ask: AiQuestionAskSchema,
  seconds: z.number(),
});
export const AiAskExpiredSchema = AiAskExpiredExtension.schema;
export type AiAskExpired = z.infer<typeof AiAskExpiredSchema>;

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
  costUsd: AiDecimalSchema.nullable().default(null),
});
export const AiRoutedSchema = AiRoutedExtension.schema;
export type AiRouted = z.infer<typeof AiRoutedSchema>;

export const AiPermissionDecidedExtension = defineExtension("permission_decided", {
  askId: z.string().min(1),
  capability: z.string().min(1),
  scope: z.string(),
  approved: z.boolean(),
  duration: z.string().nullable().default(null),
  by: z.string().nullable().default(null),
  reason: z.string().nullable().default(null),
});
export const AiPermissionDecidedSchema = AiPermissionDecidedExtension.schema;
export type AiPermissionDecided = z.infer<typeof AiPermissionDecidedSchema>;

export const AiToolDispatchedExtension = defineExtension("tool_dispatched", {
  toolUseId: z.string().min(1),
  attempt: z.number().int().min(1).default(1),
  at: z.date(),
});
export const AiToolDispatchedSchema = AiToolDispatchedExtension.schema;
export type AiToolDispatched = z.infer<typeof AiToolDispatchedSchema>;

export const AiToolInputModifiedExtension = defineExtension("tool_input_modified", {
  toolUseId: z.string().min(1),
  input: z.record(z.string(), z.unknown()),
  by: z.string().nullable().default(null),
});
export const AiToolInputModifiedSchema = AiToolInputModifiedExtension.schema;
export type AiToolInputModified = z.infer<typeof AiToolInputModifiedSchema>;

export const AiToolErroredExtension = defineExtension("tool_errored", {
  toolUseId: z.string().min(1),
  error: AiToolErrorSchema,
});
export const AiToolErroredSchema = AiToolErroredExtension.schema;
export type AiToolErrored = z.infer<typeof AiToolErroredSchema>;

export const AiToolClosedExtension = defineExtension("tool_closed", {
  toolUseId: z.string().min(1),
  reason: z.string(),
  failed: z.boolean().default(false),
});
export const AiToolClosedSchema = AiToolClosedExtension.schema;
export type AiToolClosed = z.infer<typeof AiToolClosedSchema>;

export const AiRepairRequestedExtension = defineExtension(REPAIR_REQUESTED_EXTENSION, {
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

export const AiHarnessRunExtension = defineExtension("harness_run", {
  harness: z.string().min(1),
  sessionId: z.string().nullable().default(null),
  resumeNote: z.string().nullable().optional(),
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

export const AiTitledExtension = defineExtension("titled", {
  node: z.string().min(1),
  text: z.string().min(1),
  address: z.string().min(1),
  usage: AiUsageSchema,
});
export const AiTitledSchema = AiTitledExtension.schema;
export type AiTitled = z.infer<typeof AiTitledSchema>;

export const AiClassifiedExtension = defineExtension("classified", {
  node: z.string().min(1),
  label: z.string().min(1),
  reason: z.string().default(""),
  address: z.string().min(1),
  usage: AiUsageSchema,
});
export const AiClassifiedSchema = AiClassifiedExtension.schema;
export type AiClassified = z.infer<typeof AiClassifiedSchema>;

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
    tags: z
      .array(z.string())
      .readonly()
      .default(() => []),
  })
  .readonly();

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

export const AiTurnSummarizedExtension = defineExtension("turn_summarized", {
  node: z.string().min(1),
  text: z.string().min(1),
  address: z.string().min(1),
  usage: AiUsageSchema,
  /** The turn the summary is of; absent in records made before turns were named. */
  turnId: z.string().min(1).optional(),
  /** null or absent: the whole turn. */
  throughMessageId: z.string().min(1).nullable().optional(),
});
export const AiTurnSummarizedSchema = AiTurnSummarizedExtension.schema;
export type AiTurnSummarized = z.infer<typeof AiTurnSummarizedSchema>;

export const AiSummarizedExtension = defineExtension(SUMMARIZED_EXTENSION, {
  node: z.string().min(1),
  summaryMessageId: z.string().min(1),
  covers: z.array(z.string()).min(1).readonly(),
  body: z.string().default(""),
  leftOut: z.string().default(""),
  keptMessages: z.array(z.string()).readonly().default(() => []),
  skippedMessages: z.array(z.string()).readonly().default(() => []),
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
 * A fact: the context now shows a stored summary in place of the messages it names. `activeSummaryId` is a
 * checkpoint id (the sessions summary table) or the id of an in-transcript AiSummarized summary message; it is null for
 * a record that only shrinks tool results. `shrunkToolUseIds` are the tool results cut to fit.
 */
export const AiContextCompactedExtension = defineExtension(CONTEXT_COMPACTED_EXTENSION, {
  node: z.string().min(1),
  activeSummaryId: z.string().min(1).nullable().default(null),
  covers: z.array(z.string()).readonly().default(() => []),
  tokensBefore: z.number().int().min(0),
  tokensAfter: z.number().int().min(0),
  shrunkToolUseIds: z.array(z.string()).readonly().default(() => []),
  /** Characters kept of a cut result, by tool use id, where it is not the usual amount. */
  shrunkKeepChars: z.record(z.string(), z.number().int().min(0)).readonly().default(() => ({})),
  dedupedSkills: z.boolean().default(false),
  /** The compact block message this pass added. */
  summaryMessageId: z.string().min(1).nullable().default(null),
  /** How the pass ended; null for a record that only applies a stored block. */
  outcome: z.enum(["compacted", "short", "failed"]).nullable().default(null),
  failureReason: z.string().nullable().default(null),
  address: z.string().min(1).optional(),
});
export const AiContextCompactedSchema = AiContextCompactedExtension.schema;
export type AiContextCompacted = z.infer<typeof AiContextCompactedSchema>;

export const AiSummaryFailedExtension = defineExtension(SUMMARY_FAILED_EXTENSION, {
  node: z.string().min(1),
  code: z.string(),
  message: z.string().default(""),
});
export const AiSummaryFailedSchema = AiSummaryFailedExtension.schema;
export type AiSummaryFailed = z.infer<typeof AiSummaryFailedSchema>;

export type Definition<T extends AiExtension> = { readonly is: (part: AiContent) => part is T };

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

export function recalledIn(messages: Iterable<AiMessage>): AiMemoryRecalled | null {
  return latest(messages, AiMemoryRecalledExtension);
}

export function titled(messages: Iterable<AiMessage>): AiTitled | null {
  return latest(messages, AiTitledExtension);
}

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
      for (const part of aiMessageExtensions(message, kind as Definition<AiExtension & { usage?: AiUsage | undefined }>)) {
        if (part.usage !== undefined) {
          used.push(part.usage);
        }
      }
    }
  }
  return used;
}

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
      for (const compacted of aiMessageExtensions(message, AiContextCompactedExtension)) {
        compacted.covers.forEach((id) => found.add(id));
      }
    }
  }
  return found;
}

/**
 * The messages of `of` that the turn itself wrote: not a compact block (it holds earlier turns) and not one that a
 * repair replaced. A message that a compaction covers is still the turn's own.
 */
export function ownMessages(transcript: readonly AiMessage[], of: readonly AiMessage[]): AiMessage[] {
  const other = new Set<string>(summariesOf(transcript).keys());
  for (const message of transcript) {
    if (message.role === STEP) {
      aiMessageExtensions(message, AiToolRepairedExtension).forEach((repair) => repair.hides.forEach((id) => other.add(id)));
    }
  }
  return of.filter((message) => !(message.id !== null && other.has(message.id)));
}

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

/** The compactions of a transcript, oldest first. */
export function compactionsOf(messages: Iterable<AiMessage>): AiContextCompacted[] {
  const found: AiContextCompacted[] = [];
  for (const message of messages) {
    if (message.role === STEP) {
      found.push(...aiMessageExtensions(message, AiContextCompactedExtension));
    }
  }
  return found;
}

/** The tool results the compactions cut, by tool use id. */
export function shrunkToolUseIdsOf(messages: Iterable<AiMessage>): ReadonlySet<string> {
  return new Set(compactionsOf(messages).flatMap((one) => one.shrunkToolUseIds));
}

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

export function standingApproval(
  messages: readonly AiMessage[],
  turn: readonly AiMessage[],
  tool: string,
  callerId: string | null = null,
): AiApproval | null {
  let found: AiApproval | null = null;
  const firstOfTurn = messages.length - turn.length;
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

export function stepMessage(parts: Iterable<AiContent>, options: { readonly id?: string | null } = {}): AiMessage {
  return AiMessageSchema.parse({ id: options.id ?? null, role: STEP, content: [...parts] });
}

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
