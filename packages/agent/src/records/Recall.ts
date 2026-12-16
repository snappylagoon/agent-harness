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

/**
 * Recall: the facts a turn is given before its first model call, as values.
 *
 *     AiRecall({ candidates })           what the session side found for the turn: on its context, never sent
 *     AiMemoryRecalled({ facts })        what the `memory_recall` node chose: a step record, in the turn's transcript
 *
 * The host that keeps the facts finds the **candidates** before the turn starts (it has the store; the loop does not) and
 * puts them on the turn's context (`AiTurnContext.recall`). The `memory_recall` node judges them, cuts them to a budget and
 * leaves an `AiMemoryRecalled` record. **The record is what is injected**: `aiAgentContextToContext` renders the record of
 * the turn in flight as one `user` message, right before the turn's first message, and never anywhere else. The message is
 * never in the transcript, so the history a later turn replays is the same bytes; a record of an earlier turn renders
 * nothing. A resumed turn has its record back from its stored messages, so it is given what it started with and is never
 * judged again.
 */

/**
 * The injected message's id, or its prefix: it is built from the stored record, never stored itself. A request holds one per
 * turn that recalled, and ids are unique in a context, so each is `memory-recall:` and the id of its turn's first message.
 */
export const RECALL_MESSAGE_ID = "memory-recall";

/** One fact the host found for the turn: its id, kind and statement, and how relevant the search found it. */
export const AiRecallCandidateSchema = z
  .strictObject({
    id: z.string().min(1),
    kind: z.string().min(1),
    statement: z.string().min(1),
    relevance: z.number().nullable().default(null),
  })
  .readonly();
export type AiRecallCandidate = z.infer<typeof AiRecallCandidateSchema>;

/**
 * What the host found for a turn, best first: what the `memory_recall` node starts from. `error` says why the host found
 * nothing it could trust (a failed query): the node records it and injects nothing.
 */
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

/**
 * What a `memory_recall` node gave the turn (possibly nothing), and what it cost: the facts injected, in order, the
 * candidates it left out, whether a model judged them (`address`, `usage`), and about how many tokens it injected.
 */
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
  /** The judge's model, when it ran and answered. */
  address: z.string().nullable().default(null),
  usage: AiUsageSchema.default(() => ZERO_USAGE),
  tokens: z.number().int().min(0).default(0),
});
export const AiMemoryRecalledSchema = AiMemoryRecalledExtension.schema;
export type AiMemoryRecalled = z.infer<typeof AiMemoryRecalledSchema>;

/**
 * What a turn was given from memory, in order: the facts its recall injected (its `AiMemoryRecalled` record) and the
 * facts its `memory` searches returned (op `search`, not `read`). Give it the turn's own messages. A fact the turn was given is known: its
 * `fact_extraction` is told so, and the journal keeps no new copy of it.
 */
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

/** The injected message's text: the lead (the facts are data), then one line a fact. */
export function recalledText(facts: readonly AiRecalledFact[]): string {
  return `${MEMORY_LEAD}\n\n${facts.map((fact) => factLine(fact.kind, fact.statement)).join("\n")}`;
}

/** The `user` message a record injects before the message `before` (its turn's first), or `null` when it chose nothing. */
export function recallMessage(record: AiMemoryRecalled, before: string | null = null): AiMessage | null {
  if (record.facts.length === 0) {
    return null;
  }
  return aiMessageFromText(AiRole.USER, recalledText(record.facts), { id: before === null ? RECALL_MESSAGE_ID : `${RECALL_MESSAGE_ID}:${before}` });
}

/**
 * The chosen facts by relevance (the host's order where it gave none), until `maxItems` or about `maxTokens`: a fact too
 * long for what is left is skipped, and a shorter one after it may still fit.
 */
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
