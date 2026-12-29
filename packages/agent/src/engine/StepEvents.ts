import { assertNever, type AiUsage } from "@agent-harness/core/Authoring";
import type { z } from "zod";
import type { AiAnyEventDefinition, AiEventPayload } from "../events/Emitter";
import { AiTurnOutcome } from "../records/Outcome";
import type { AiGraphStep } from "./Step";

export const AiEndingKind = {
  Closed: "closed",
  Failed: "failed",
  Canceled: "canceled",
} as const;
export type AiEndingKind = (typeof AiEndingKind)[keyof typeof AiEndingKind];

export function aiEndingKindOf(status: AiTurnOutcome): AiEndingKind {
  switch (status) {
    case AiTurnOutcome.Failed:
      return AiEndingKind.Failed;
    case AiTurnOutcome.Canceled:
      return AiEndingKind.Canceled;
    case AiTurnOutcome.Completed:
    case AiTurnOutcome.Exhausted:
    case AiTurnOutcome.Suspended:
      return AiEndingKind.Closed;
    default:
      return assertNever(status);
  }
}

export type AiEnding = {
  readonly reason: string;
  readonly kind: AiEndingKind;
};

export function aiEnding(reason: string, kind: AiEndingKind = AiEndingKind.Closed): AiEnding {
  return { reason, kind };
}

export function aiGraphStepNow(step: AiGraphStep): Date {
  return step.clock.now();
}

export async function aiGraphStepPrice(step: AiGraphStep, address: string, usage: AiUsage): Promise<string | null> {
  return step.pricer !== null ? step.pricer.cost(address, usage, aiGraphStepNow(step)) : null;
}

export async function emitEvent<D extends AiAnyEventDefinition>(
  step: AiGraphStep,
  definition: D,
  payload: AiEventPayload<D>,
): Promise<z.infer<D["schema"]>> {
  return step.emit.emit(definition, payload);
}
