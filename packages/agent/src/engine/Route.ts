/**
 * Routes: where a transition leads, an ending or a node, and the condition that must pass.
 *
 * A node's ways out are transitions (`Transition.ts`): `to(target, { when, label })`. A target is a node, an ending
 * (`END.completed`), or `BACK`, the node that asked for the latest tools. A transition does nothing but lead: counting a
 * step and announcing tool calls are the graph's own, from what a node is and what it returns.
 */

import { AiTurnOutcome } from "../records/Outcome";
import type { AiCondition } from "./Conditions";
import type { AiMove } from "./Move";
import type { AiNode } from "./Node";

/** A route that ends the turn, in `outcome`. The graph runs its closer first. */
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

/**
 * A target that is not one node: *the node that produced the latest batch of tool calls*, read from the transcript when
 * the turn gets there, so shared nodes (`approval`, `ask`, `run tools`) return to whichever role asked. The graph reads it
 * as an edge to every model node.
 */
export class AiBack {
  readonly name: string = "back";

  toString(): string {
    return "BACK";
  }
}

export const BACK = new AiBack();

export type AiTarget = AiNode | AiEnd | AiBack;

/** Where a transition leads: a target, and the condition that must pass, if it has one. */
export type AiRoute = {
  readonly target: AiTarget;
  readonly when: AiCondition | null;
  /** Why it is taken, in a word: `graph.routed` and the edge id carry it. */
  readonly label: string | null;
};

export function aiRoute(target: AiTarget, options: { when?: AiCondition | null; label?: string | null } = {}): AiRoute {
  return { target, when: options.when ?? null, label: options.label ?? null };
}

/**
 * Whether this route may be taken: no condition, or the condition says so. `timeout` is the graph's default (seconds) for
 * an async condition with none of its own.
 */
export async function aiRoutePasses(route: AiRoute, move: AiMove, timeout: number | null = null): Promise<boolean> {
  return route.when === null || (await route.when.evaluate(move, timeout));
}
