import { z } from "zod";

import { AiUsageSchema } from "@agent-harness/core/generation/index";
import {
  AiRole,
  aiMessageExtensions,
  aiMessageFromText,
  aiMessageToolResults,
  aiMessageToolUses,
  defineExtension,
} from "@agent-harness/core/Messages";
import type { AiMessage } from "@agent-harness/core/Messages";
import { roughTextTokens } from "@agent-harness/core/Tokens";
import { MEMORY_LEAD, MEMORY_TOOL, MemoryOp, memoryOpOf, statementsIn } from "../tools/Memory";
import { ZERO_USAGE } from "./Usage";


export const RECALL_MESSAGE_ID = "memory-recall";

export const AiRecallCandidateSchema = z
  .strictObject({
    id: z.string().min(1),
    kind: z.string().min(1),
    statement: z.string().min(1),
    relevance: z.number().nullable().default(null),
  })
  .readonly();
export type AiRecallCandidate = z.infer<typeof AiRecallCandidateSchema>;

export const AiRecallSchema = z
  .strictObject({
    candidates: z
      .array(AiRecallCandidateSchema)
      .readonly()
      .default(() => []),
    error: z.string().nullable().default(null),
  })
  .readonly();
export type AiRecall = z.infer<typeof AiRecallSchema>;

export const AiRecalledFactSchema = z
  .strictObject({
    id: z.string().min(1),
    kind: z.string().min(1),
    statement: z.string().min(1),
  })
  .readonly();
export type AiRecalledFact = z.infer<typeof AiRecalledFactSchema>;

export const AiMemoryRecalledExtension = defineExtension("memory_recalled", {
  node: z.string().min(1),
  facts: z
    .array(AiRecalledFactSchema)
    .readonly()
    .default(() => []),
  dropped: z
    .array(z.string())
    .readonly()
    .default(() => []),
  judged: z.boolean().default(false),
  address: z.string().nullable().default(null),
  usage: AiUsageSchema.default(() => ZERO_USAGE),
  tokens: z.number().int().min(0).default(0),
});
export const AiMemoryRecalledSchema = AiMemoryRecalledExtension.schema;
export type AiMemoryRecalled = z.infer<typeof AiMemoryRecalledSchema>;

export function givenStatements(messages: Iterable<AiMessage>): string[] {
  const given: string[] = [];
  const searches = new Set<string>();
  for (const message of messages) {
    for (const record of aiMessageExtensions(message, AiMemoryRecalledExtension)) {
      given.push(...record.facts.map((fact) => fact.statement));
    }
    for (const use of aiMessageToolUses(message)) {
      if (use.name === MEMORY_TOOL && memoryOpOf(use.input) === MemoryOp.Search) {
        searches.add(use.toolUseId);
      }
    }
    for (const result of aiMessageToolResults(message)) {
      if (searches.has(result.toolUseId) && !result.isError) {
        given.push(...statementsIn(result.output));
      }
    }
  }
  return given;
}

export function factLine(kind: string, statement: string): string {
  return `- (${kind}) ${statement}`;
}

export function recalledText(facts: readonly AiRecalledFact[]): string {
  return `${MEMORY_LEAD}\n\n${facts.map((fact) => factLine(fact.kind, fact.statement)).join("\n")}`;
}

export function recallMessage(record: AiMemoryRecalled, before: string | null = null): AiMessage | null {
  if (record.facts.length === 0) {
    return null;
  }
  return aiMessageFromText(AiRole.USER, recalledText(record.facts), { id: before === null ? RECALL_MESSAGE_ID : `${RECALL_MESSAGE_ID}:${before}` });
}

export function budgeted(chosen: readonly AiRecallCandidate[], maxItems: number, maxTokens: number): AiRecallCandidate[] {
  const ordered = chosen
    .map((candidate, index) => ({ candidate, index }))
    .sort((a, b) => (b.candidate.relevance ?? -1) - (a.candidate.relevance ?? -1) || a.index - b.index);
  const kept: AiRecallCandidate[] = [];
  for (const { candidate } of ordered) {
    if (kept.length >= maxItems) {
      break;
    }
    const facts = [...kept, candidate].map((c) => ({ id: c.id, kind: c.kind, statement: c.statement }));
    if (roughTextTokens(recalledText(facts)) <= maxTokens) {
      kept.push(candidate);
    }
  }
  return kept;
}
