
import { AiTurnOutcome } from "../records/Outcome";
import type { AiCondition } from "./Conditions";
import type { AiMove } from "./Move";
import type { AiNode } from "./Node";

export class AiEnd {
  constructor(readonly outcome: AiTurnOutcome) {}

  toString(): string {
    return `END.${this.outcome}`;
  }
}

export const END = {
  completed: new AiEnd(AiTurnOutcome.Completed),
  failed: new AiEnd(AiTurnOutcome.Failed),
  exhausted: new AiEnd(AiTurnOutcome.Exhausted),
  canceled: new AiEnd(AiTurnOutcome.Canceled),
} as const;

export class AiBack {
  readonly name: string = "back";

  toString(): string {
    return "BACK";
  }
}

export const BACK = new AiBack();

export type AiTarget = AiNode | AiEnd | AiBack;

export type AiRoute = {
  readonly target: AiTarget;
  readonly when: AiCondition | null;
  readonly label: string | null;
};

export function aiRoute(target: AiTarget, options: { when?: AiCondition | null; label?: string | null } = {}): AiRoute {
  return { target, when: options.when ?? null, label: options.label ?? null };
}

export async function aiRoutePasses(route: AiRoute, move: AiMove, timeout: number | null = null): Promise<boolean> {
  return route.when === null || (await route.when.evaluate(move, timeout));
}
