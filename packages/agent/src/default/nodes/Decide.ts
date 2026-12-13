import { type AiMessage, OPERATIONS } from "@agent-harness/core";
import type { AiDecision } from "@agent-harness/core/operations/Results";
import type { DecideInput } from "../../operations/Chat";
import { AiDecidedSchema } from "../../records/Messages";
import type { AiDecided } from "../../records/Messages";
import { AspectNode } from "./AspectNode";
import type { AspectInit } from "./AspectNode";
import { AiRead } from "./Read";

/**
 * Answer a yes/no `question` about what is read (the latest user message, unless `of` says otherwise): the
 * `decisions.decide` operation. Its run is on the `operation.*` event; the answer is the node's `AiDecided` record.
 */
export class Decide extends AspectNode<DecideInput, AiDecision, AiDecided> {
  protected readonly operationId = OPERATIONS["decisions.decide"].id;
  private readonly question: string;
  private readonly own: { readonly guidance?: string };

  constructor(question: string, init: AspectInit & { guidance?: string } = {}) {
    super(OPERATIONS["decisions.decide"].id, init, AiRead.LastUser);
    this.question = question;
    this.own = init.guidance ? { guidance: init.guidance } : {};
  }

  protected chooseInput(messages: readonly AiMessage[]): DecideInput | null {
    return messages.length === 0 ? null : { question: this.question, context: messages, ...this.own };
  }

  protected async record(result: AiDecision): Promise<AiDecided> {
    return AiDecidedSchema.parse({
      node: this.name,
      yes: result.yes,
      reason: result.reason,
      address: result.address,
      usage: result.usage,
    });
  }
}
