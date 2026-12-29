import { type AiMessage, OPERATIONS, aiMessageExtensions } from "@agent-harness/core";
import type { AiFacts } from "@agent-harness/core/Authoring";
import type { ExtractInput } from "../../operations/Chat";
import type { AiGraphStep } from "../../engine/Step";
import type { AiAgentContext } from "../../records/Context";
import { AiFactsExtractedSchema, AiTurnSummarizedExtension, knownFacts, ownMessages } from "../../records/Messages";
import type { AiFactsExtracted } from "../../records/Messages";
import { givenStatements } from "../../records/Recall";
import { AspectNode } from "./AspectNode";
import type { AspectInit } from "./AspectNode";
import { AiRead } from "./Read";

/** The last message that a turn summary of this turn read, or null. */
function extractedThrough(context: AiAgentContext): string | null {
  const records = context.turn.messages.flatMap((message) => aiMessageExtensions(message, AiTurnSummarizedExtension));
  const own = new Set(context.turn.messages.map((message) => message.id));
  return records.findLast((record) => record.throughMessageId != null && own.has(record.throughMessageId))?.throughMessageId ?? null;
}

export class FactExtraction extends AspectNode<ExtractInput, AiFacts, AiFactsExtracted> {
  protected readonly operationId = OPERATIONS["memory.extract"].id;
  private readonly extra: Record<string, unknown>;

  constructor(init: AspectInit & { kinds?: Iterable<string> | null; guidance?: string } = {}) {
    super(OPERATIONS["memory.extract"].id, init, AiRead.Turn);
    this.extra = {};
    if (init.guidance !== undefined && init.guidance !== "") {
      this.extra["guidance"] = init.guidance;
    }
    if (init.kinds !== undefined && init.kinds !== null) {
      this.extra["kinds"] = [...init.kinds];
    }
  }

  protected chooseInput(messages: readonly AiMessage[], context: AiAgentContext, step: AiGraphStep): ExtractInput | null {
    // Of the turn: also what a compaction has covered since, and never its block.
    const own = this.of === AiRead.Turn ? ownMessages(context.messages, context.turn.messages.filter((message) => message.role.sent)) : messages;
    // A compaction of a session's turn already extracted what its turn summary read.
    const through = step.compaction === null ? null : extractedThrough(context);
    const unread = own.slice(through === null ? 0 : own.findIndex((message) => message.id === through) + 1);
    if (unread.length === 0) {
      return null;
    }
    return {
      messages: unread,
      known: [...knownFacts(context.messages), ...givenStatements(context.turn.messages)],
      extra: this.extra,
    };
  }

  protected async record(result: AiFacts): Promise<AiFactsExtracted> {
    return AiFactsExtractedSchema.parse({
      node: this.name,
      items: result.items.map((f) => ({ kind: f.kind, text: f.text, fromMessages: f.fromMessages, tags: f.tags })),
      address: result.address,
      usage: result.usage,
    });
  }
}

export const FACT_EXTRACTION = new FactExtraction();
