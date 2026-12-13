import { type AiMessage, OPERATIONS } from "@agent-harness/core";
import type { AiTurnSummary } from "@agent-harness/core/operations/Results";
import type { TurnSummaryInput } from "../../operations/Chat";
import { AiTurnSummarizedSchema } from "../../records/Messages";
import type { AiTurnSummarized } from "../../records/Messages";
import { AspectNode } from "./AspectNode";
import type { AspectInit } from "./AspectNode";
import { AiRead } from "./Read";

/**
 * Summarise this turn (or whatever `of` reads) in one short text, for search. It runs once the answer is final and leaves an
 * `AiTurnSummarized` record, which the sessions layer stores for the turn's timeline (`graph.turnSummary.enabled`). It is a
 * side call like the others: the side calls' allowance counts it, and a failure leaves the turn as it is (`operation.failed`).
 */
export class TurnSummary extends AspectNode<TurnSummaryInput, AiTurnSummary, AiTurnSummarized> {
  protected readonly operationId = OPERATIONS["summaries.turn"].id;
  private readonly own: { readonly guidance?: string };

  constructor(init: AspectInit & { guidance?: string } = {}) {
    super(OPERATIONS["summaries.turn"].id, init, AiRead.Turn);
    this.own = init.guidance ? { guidance: init.guidance } : {};
  }

  protected chooseInput(messages: readonly AiMessage[]): TurnSummaryInput | null {
    return messages.length === 0 ? null : { messages, ...this.own };
  }

  protected async record(result: AiTurnSummary): Promise<AiTurnSummarized> {
    return AiTurnSummarizedSchema.parse({ node: this.name, text: result.text, address: result.address, usage: result.usage });
  }
}
