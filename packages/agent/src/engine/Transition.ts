
import { AiCondition, asCondition } from "./Conditions";
import type { AiConditionTest } from "./Conditions";
import { AiEnd } from "./Route";
import type { AiTarget } from "./Route";
import type { AiNode } from "./Node";

export type AiTransition = {
  readonly target: AiTarget;
  readonly when: AiCondition | null;
  readonly label: string | null;
  readonly offer: string | null;
  readonly rule: boolean;
};

export function aiTransitionNamed(transition: AiTransition): string {
  if (transition.label) {
    return transition.label;
  }
  return transition.target instanceof AiEnd ? transition.target.outcome : transition.target.name;
}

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

export type AiNodeTransitions = {
  readonly node: AiNode;
  readonly transitions: readonly AiTransition[];
};

export function aiNodeTransitions(node: AiNode, ...transitions: AiTransition[]): AiNodeTransitions {
  return { node, transitions };
}
