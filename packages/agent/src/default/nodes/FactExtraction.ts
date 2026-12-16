import { type AiMessage, OPERATIONS } from "@agent-harness/core";
import type { AiFacts } from "@agent-harness/core/operations/Results";
import type { ExtractInput } from "../../operations/Chat";
import type { AiAgentContext } from "../../records/Context";
import { AiFactsExtractedSchema, knownFacts } from "../../records/Messages";
import type { AiFactsExtracted } from "../../records/Messages";
import { givenStatements } from "../../records/Recall";
import { AspectNode } from "./AspectNode";
import type { AspectInit } from "./AspectNode";
import { AiRead } from "./Read";

/**
 * List what is worth keeping from this turn (or whatever `of` reads): statements with a kind and their source messages. This is
 * the `memory.extract` operation; the sessions layer writes the memories from its `operation.completed` event.
 *
 * What the conversation's extractions already found, and what the turn was given from memory (its recall and its
 * `memory` (op `search`) results: `givenStatements`), go to the model as known, as data: a turn does not re-learn a fact it was
 * given. The facts known from earlier runs (the history reader's) are added to them.
 */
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

  protected chooseInput(messages: readonly AiMessage[], context: AiAgentContext): ExtractInput | null {
    if (messages.length === 0) {
      return null;
    }
    return {
      messages,
      // said already: not said again; given from memory this turn: known, not learned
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
