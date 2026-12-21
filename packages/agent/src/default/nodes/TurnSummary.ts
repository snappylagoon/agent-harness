import { SUMMARY_ATTEMPT_TIMEOUT_MS } from "../../operations/RunOperation";
import { type AiMessage, OPERATIONS } from "@agent-harness/core";
import type { AiTurnSummary } from "@agent-harness/core/operations/Results";
import type { TurnSummaryInput } from "../../operations/Chat";
import { AiTurnSummarizedSchema } from "../../records/Messages";
import type { AiTurnSummarized } from "../../records/Messages";
import { AspectNode } from "./AspectNode";
import type { AspectInit } from "./AspectNode";
import { AiRead } from "./Read";

export class TurnSummary extends AspectNode<TurnSummaryInput, AiTurnSummary, AiTurnSummarized> {
  protected readonly operationId = OPERATIONS["summaries.turn"].id;
  protected override readonly timeoutMs: number | undefined = SUMMARY_ATTEMPT_TIMEOUT_MS;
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
