import { OPERATIONS, aiMessageModelText, type AiMessage } from "@agent-harness/core";
import type { AiClassification } from "@agent-harness/core/operations/Results";
import type { ClassifyInput } from "../../operations/Chat";
import type { OperationDefinition } from "../../operations/RunOperation";
import { AiClassifiedSchema } from "../../records/Messages";
import type { AiClassified } from "../../records/Messages";
import { AspectNode } from "./AspectNode";
import type { AspectInit } from "./AspectNode";
import { AiRead } from "./Read";

/**
 * Choose one of `labels` for what is read (the latest user message, unless `of` says otherwise): the `decisions.classify`
 * operation. A label outside `labels` is never a decision (the chain hands over). The run is on the `operation.*` event; the
 * label is the node's `AiClassified` record.
 */
export class Classify extends AspectNode<ClassifyInput, AiClassification, AiClassified> {
  protected readonly operationId = OPERATIONS["decisions.classify"].id;
  private readonly labels: readonly string[];
  private readonly fallbackLabel: string | null;
  private readonly own: { readonly guidance?: string };

  constructor(labels: Iterable<string>, init: AspectInit & { fallback?: string | null; guidance?: string } = {}) {
    super(OPERATIONS["decisions.classify"].id, init, AiRead.LastUser);
    this.labels = [...labels];
    this.fallbackLabel = init.fallback ?? null;
    this.own = init.guidance ? { guidance: init.guidance } : {};
  }

  protected override definition(): OperationDefinition<ClassifyInput, AiClassification> {
    return { ...super.definition(), accepts: (value) => this.labels.includes(value.label) };
  }

  protected chooseInput(messages: readonly AiMessage[]): ClassifyInput | null {
    const first = messages[0];
    if (first === undefined) {
      return null;
    }
    return { text: messages.length === 1 ? aiMessageModelText(first) : messages, labels: this.labels, fallback: this.fallbackLabel, ...this.own };
  }

  protected async record(result: AiClassification): Promise<AiClassified> {
    return AiClassifiedSchema.parse({
      node: this.name,
      label: result.label,
      reason: result.reason,
      address: result.address,
      usage: result.usage,
    });
  }
}
