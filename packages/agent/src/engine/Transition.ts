/**
 * Transitions: where a node can go next, under what condition, and why, in one ordered list per node.
 *
 *     GENERATE.transitions(
 *       to(ASK,      { when: hasToolCalls(),  label: "tool calls" }),
 *       to(END.completed, { when: isFinalAnswer(), label: "final answer" }),
 *       to(GENERATE,                             { label: "more to do" }),
 *     )
 *
 * The first transition whose condition passes is taken, so the order is the priority, and the last has no `when`: it is
 * the default. A `when` is any callable of the move (`Conditions.ts`); a bare lambda is described by its label. The label
 * names the edge (`generate.tool calls`), shows in `graph.routed` and in `describe()`, and is how a graph is extended
 * (`insert(..., { before: "tool calls" })`). It defaults to the target's name, or to the ending (`completed`).
 *
 * `canceled` and `failed` are the one thing a transition list does not decide: a node that returns either ends the turn
 * that way before its transitions are asked, and the kit's own cancel route stays first.
 */

import { AiCondition, asCondition } from "./Conditions";
import type { AiConditionTest } from "./Conditions";
import { AiEnd } from "./Route";
import type { AiTarget } from "./Route";
import type { AiNode } from "./Node";

/** One way out of a node: where, when, and why. */
export type AiTransition = {
  readonly target: AiTarget;
  readonly when: AiCondition | null;
  readonly label: string | null;
  /** What an assistant reads: this move may be chosen. */
  readonly offer: string | null;
  /** An offer that is also a rule: its `when` decides under `rules`, and only guards otherwise. */
  readonly rule: boolean;
};

/** The label a transition goes by: the one given, else the target's name or ending. */
export function aiTransitionNamed(transition: AiTransition): string {
  if (transition.label) {
    return transition.label;
  }
  return transition.target instanceof AiEnd ? transition.target.outcome : transition.target.name;
}

/**
 * A transition to `target`, taken when `when` passes (always, when it is left out).
 *
 * With `offer`, an assistant may pick it: `when` is then the guard that makes it available, and the label is the id the
 * assistant answers with. `rule: true` makes the offer also a rule, so under `rules` it is taken when `when` passes, and
 * it needs both an `offer` and a `when`.
 */
export function to(
  target: AiTarget,
  options: {
    when?: AiCondition | AiConditionTest | null;
    label?: string | null;
    offer?: string | null;
    rule?: boolean;
  } = {},
): AiTransition {
  const when = options.when ?? null;
  const label = options.label ?? null;
  const offer = options.offer ?? null;
  const rule = options.rule ?? false;
  if (rule && (offer === null || when === null)) {
    throw new Error("rule: true makes an offer a rule too, so it needs an `offer` and a `when`");
  }
  if (offer !== null && offer.trim() === "") {
    throw new Error("an offer says what it is for: `offer` is empty");
  }
  const condition = when === null ? null : asCondition(when, label);
  return { target, when: condition, label, offer, rule };
}

/** A node and its ordered transitions: what `aiNodeTransitions(NODE, ...)` returns, and a graph takes. */
export type AiNodeTransitions = {
  readonly node: AiNode;
  readonly transitions: readonly AiTransition[];
};

/** `NODE.transitions(...)`: this node's ways out, in priority order. */
export function aiNodeTransitions(node: AiNode, ...transitions: AiTransition[]): AiNodeTransitions {
  return { node, transitions };
}
