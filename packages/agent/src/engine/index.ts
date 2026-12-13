/**
 * The engine: a graph that runs itself. Nodes, transitions, conditions, the move a condition reads, the budget, and the
 * graph that walks them. Builds on `records` and `events`.
 *
 * Python's `engine/__init__.py` re-exports nothing; this barrel gathers what a graph author reaches for.
 */

export { elapsedSeconds, exhaustedBy } from "./Budget";
export { AiCondition, AiConditionError, condition } from "./Conditions";
export { AiGraph, AiGraphError } from "./Graph";
export type { AiGraphResult } from "./Graph";
export { AiNode, AiNodeContractError, AiNodeOutput, AiOutcome } from "./Node";
export type { AiNodeInput } from "./Node";
export { AiBack, AiEnd, BACK, END } from "./Route";
export { aiGraphStep } from "./Step";
export type { AiGraphStep } from "./Step";
export { to } from "./Transition";
export type { AiNodeTransitions, AiTransition } from "./Transition";
