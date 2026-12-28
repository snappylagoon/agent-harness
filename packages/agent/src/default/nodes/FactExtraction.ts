import { type AiMessage, OPERATIONS, roughTokenCounter } from "@agent-harness/core";
import type { AiFacts } from "@agent-harness/core/Authoring";
import type { ExtractInput } from "../../operations/Chat";
import type { AiAgentContext } from "../../records/Context";
import { AiFactsExtractedSchema, knownFacts } from "../../records/Messages";
import type { AiFactsExtracted } from "../../records/Messages";
import { givenStatements } from "../../records/Recall";
import { operationSettings } from "../../records/Settings";
import { AspectNode } from "./AspectNode";
import type { AspectInit } from "./AspectNode";
import { AiRead } from "./Read";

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
    // A long turn gets its memories from its turn summary, at compaction.
    const limit = operationSettings(context.settings.operations, OPERATIONS["compaction.context"].id).options.long_turn_tokens;
    if (messages.length === 0 || (limit !== undefined && roughTokenCounter(context.turn.messages.filter((m) => m.role.sent)) > limit)) {
      return null;
    }
    return {
      messages,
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
