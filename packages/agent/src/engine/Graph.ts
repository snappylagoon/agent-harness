
import { AiRole, aiMessageFromText, assertNever, type AiCallError, AiErrorCode } from "@agent-harness/core";
import { AiCallErrorKind } from "@agent-harness/core/Errors";
import { aiSteer } from "./Steering";
import { aiCallError, aiMessagesOpenToolUseIds } from "@agent-harness/core/generation/index";
import { log } from "@agent-harness/core/generation/index";
import {
  AiAgentCommandName,
  AiBoundary,
  AiBudgetCheckedEvent,
  AiControlAppliedEvent,
  AiGraphRoutedEvent,
  AiMessageSource,
  AiTurnSuspendedEvent,
} from "../events/Kinds";
import { AiCommitError } from "../events/Emitter";
import { safeCauseOfEnd } from "../records/Cause";
import type { AiTurnCause } from "../records/Cause";
import { aiAgentContextWithTurn, aiTurnSpendWithElapsed, aiTurnSpendWithHeld, aiTurnSpendWithStep } from "../records/Context";
import { AiBudgetDimension } from "../records/Context";
import type { AiAgentContext } from "../records/Context";
import { AiGeneratedExtension, AiRoutedExtension, latest } from "../records/Messages";
import { AiTurnOutcome } from "../records/Outcome";
import { AiGraphRouting, OFFER_LABEL } from "../records/Routing";
import type { AiOffer } from "../records/Routing";
import type { AiSuspension } from "../records/Suspension";
import { AiTurnEnd, aiTurnEndOf } from "../records/TurnEnd";
import { ASSISTANT_ROUTING } from "./AssistantRouting";
import { TIME_LIMIT_TEXT, budgetRemaining, elapsedSeconds, exhaustedBy, timeLimitDue } from "./Budget";
import { AiConditionError, canceled, interruptible } from "./Conditions";
import { describe, toMermaid } from "./Describe";
import type { AiMove } from "./Move";
import { AiNode, AiNodeOutput, AiOutcome } from "./Node";
import { AiBack, AiEnd, END, aiRoute, aiRoutePasses } from "./Route";
import type { AiRoute } from "./Route";
import type { AiTarget } from "./Route";
import { aiEnding, aiEndingKindOf, aiGraphStepNow, emitEvent } from "./Step";
import type { AiGraphStep } from "./Step";
import { announceCancel, announceSteers, appendMessages, settleCancel, settleSteers } from "./Transcript";
import { aiTransitionNamed, to } from "./Transition";
import type { AiNodeTransitions, AiTransition } from "./Transition";

export const ENTRY = "request";
export const RESUME = "resume";
export const REDIRECT = "redirect";
export const STEERED = "steered";
export const BUDGET = "budget";
export const CANCEL = "cancel";

const ENDS_BY_OUTCOME: readonly (readonly [AiOutcome, AiEnd])[] = [
  [AiOutcome.Canceled, END.canceled],
  [AiOutcome.Failed, END.failed],
];

export class AiGraphError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AiGraphError";
  }
}

export type AiGraphResult = AiTurnEnd & {
  readonly context: AiAgentContext;
  readonly edge: string;
};

export const AiEdgeKind = {
  Rule: "rule",
  Default: "default",
  Offer: "offer",
  OfferRule: "offer_rule",
  Assist: "assist",
  AssistExit: "assist_exit",
  Outcome: "outcome",
} as const;
export type AiEdgeKind = (typeof AiEdgeKind)[keyof typeof AiEdgeKind];

type AiEdgeCommon = { readonly id: string; readonly route: AiRoute; readonly label: string };

export type AiEdge = AiEdgeCommon &
  (
    | { readonly kind: typeof AiEdgeKind.Rule }
    | { readonly kind: typeof AiEdgeKind.Default }
    | { readonly kind: typeof AiEdgeKind.Offer; readonly offer: string }
    | { readonly kind: typeof AiEdgeKind.OfferRule; readonly offer: string }
    | { readonly kind: typeof AiEdgeKind.Assist }
    | { readonly kind: typeof AiEdgeKind.AssistExit; readonly source: string }
    | { readonly kind: typeof AiEdgeKind.Outcome; readonly outcome: AiOutcome }
  );

export type AiOfferEdge = Extract<AiEdge, { readonly offer: string }>;

function isOfferEdge(candidate: AiEdge): candidate is AiOfferEdge {
  return candidate.kind === AiEdgeKind.Offer || candidate.kind === AiEdgeKind.OfferRule;
}

function aiEdgeIsRule(candidate: AiEdge): boolean {
  switch (candidate.kind) {
    case AiEdgeKind.Rule:
    case AiEdgeKind.Default:
    case AiEdgeKind.OfferRule:
      return true;
    case AiEdgeKind.Offer:
    case AiEdgeKind.Assist:
    case AiEdgeKind.AssistExit:
    case AiEdgeKind.Outcome:
      return false;
    default:
      return assertNever(candidate, "edge kind");
  }
}

function transitionEdge(
  id: string,
  route: AiRoute,
  label: string,
  transition: { readonly offer: string | null; readonly rule: boolean },
  isLast: boolean,
): AiEdge {
  const common = { id, route, label };
  if (transition.offer !== null) {
    return transition.rule
      ? { ...common, kind: AiEdgeKind.OfferRule, offer: transition.offer }
      : { ...common, kind: AiEdgeKind.Offer, offer: transition.offer };
  }
  return { ...common, kind: isLast ? AiEdgeKind.Default : AiEdgeKind.Rule };
}

function ruleEdge(id: string, route: AiRoute, label: string): AiEdge {
  return { id, route, label, kind: AiEdgeKind.Rule };
}

function outcomeEdge(id: string, route: AiRoute, outcome: AiOutcome): AiEdge {
  return { id, route, label: outcome, kind: AiEdgeKind.Outcome, outcome };
}

export const AiChoiceBy = { Assistant: "assistant", Default: "default", Rule: "rule" } as const;
export type AiChoiceBy = (typeof AiChoiceBy)[keyof typeof AiChoiceBy];

type Choice = {
  readonly edge: AiEdge;
  readonly by: AiChoiceBy;
  readonly offers: readonly AiOffer[];
};

function choice(chosen: AiEdge, by: AiChoiceBy = AiChoiceBy.Rule, offers: readonly AiOffer[] = []): Choice {
  return { edge: chosen, by, offers };
}

function ruled(candidate: AiEdge): Choice {
  return choice(candidate, candidate.kind === AiEdgeKind.Default ? AiChoiceBy.Default : AiChoiceBy.Rule);
}

export type AiGraphOptions = {
  readonly entry: AiNode;
  readonly closer: AiNode;
  readonly nodes?: readonly AiNodeTransitions[];
  readonly any?: readonly AiTransition[];
  readonly conditionTimeout?: number | null;
};

export class AiGraph {
  readonly id: string;
  readonly entry: AiNode;
  readonly closer: AiNode;
  readonly conditionTimeout: number | null;
  readonly nodes = new Map<string, AiNode>();
  private readonly declaredTransitions = new Map<AiNode, AiNodeTransitions>();
  private readonly declaredAny: readonly AiTransition[];
  private edges = new Map<string, readonly AiEdge[]>();
  private offered = new Map<string, readonly AiOfferEdge[]>();
  private readonly exits = new Map<string, AiEdge>();
  private readonly any: readonly AiEdge[];

  constructor(id: string, options: AiGraphOptions) {
    this.id = id;
    this.conditionTimeout = options.conditionTimeout === undefined ? 10 : options.conditionTimeout;
    this.entry = options.entry;
    this.closer = options.closer;
    for (const item of options.nodes ?? []) {
      if (this.declaredTransitions.has(item.node)) {
        throw new AiGraphError(`${item.node.name}: its ways out are declared twice`);
      }
      this.declaredTransitions.set(item.node, item);
    }
    this.declaredAny = [...(options.any ?? [])];
    const cancel = aiRoute(END.canceled, { when: canceled().and(interruptible()), label: CANCEL });
    this.any = [
      ruleEdge(CANCEL, cancel, CANCEL),
      ...this.declaredAny.map((t) =>
        ruleEdge(`any.${aiTransitionNamed(t)}`, aiRoute(t.target, { when: t.when, label: aiTransitionNamed(t) }), aiTransitionNamed(t)),
      ),
    ];
    this.build();
  }

  extend(options: { nodes?: readonly AiNodeTransitions[]; any?: readonly AiTransition[] } = {}): AiGraph {
    const nodes = options.nodes ?? [];
    const replaced = new Set(nodes.map((item) => item.node));
    const kept = [...this.declaredTransitions.values()].filter((item) => !replaced.has(item.node));
    return new AiGraph(this.id, {
      entry: this.entry,
      closer: this.closer,
      nodes: [...kept, ...nodes],
      any: [...this.declaredAny, ...(options.any ?? [])],
      conditionTimeout: this.conditionTimeout,
    });
  }


  insert(
    node: AiNode | string,
    transition: AiTransition,
    options: { before?: string | null; after?: string | null; nodes?: readonly AiNodeTransitions[] },
  ): AiGraph {
    const before = options.before ?? null;
    const after = options.after ?? null;
    if ((before === null) === (after === null)) {
      throw new AiGraphError("insert takes exactly one of `before` and `after`: the label it goes next to");
    }
    const item = this.listed(node);
    const position = AiGraph.position(item, before ?? after);
    const listed = [...item.transitions];
    listed.splice(before !== null ? position : position + 1, 0, transition);
    return this.extend({ nodes: [{ node: item.node, transitions: listed }, ...(options.nodes ?? [])] });
  }

  replace(
    node: AiNode | string,
    label: string,
    transition: AiTransition,
    options: { nodes?: readonly AiNodeTransitions[] } = {},
  ): AiGraph {
    const item = this.listed(node);
    const listed = [...item.transitions];
    listed[AiGraph.position(item, label)] = transition;
    return this.extend({ nodes: [{ node: item.node, transitions: listed }, ...(options.nodes ?? [])] });
  }

  remove(node: AiNode | string, label: string): AiGraph {
    const item = this.listed(node);
    const listed = [...item.transitions];
    listed.splice(AiGraph.position(item, label), 1);
    return this.extend({ nodes: [{ node: item.node, transitions: listed }] });
  }

  named(id: string): AiGraph {
    return this.copy({ id });
  }

  prepend(node: AiNode): AiGraph {
    if (this.nodes.has(node.name)) {
      throw new AiGraphError(`${node.name}: already a node of graph ${this.id}`);
    }
    return this.copy({ entry: node, nodes: [...this.declaredTransitions.values(), node.transitions(to(this.entry))] });
  }

  before(target: AiNode | string, node: AiNode): AiGraph {
    const name = typeof target === "string" ? target : target.name;
    const found = this.nodes.get(name);
    if (found === undefined) {
      throw new AiGraphError(`${name}: no such node in graph ${this.id}`);
    }
    if (this.nodes.has(node.name)) {
      throw new AiGraphError(`${node.name}: already a node of graph ${this.id}`);
    }
    const rewired: AiNodeTransitions[] = [...this.declaredTransitions.values()].map((item) =>
      item.node === found
        ? item
        : { node: item.node, transitions: item.transitions.map((t) => (t.target === found ? { ...t, target: node } : t)) },
    );
    return this.copy({
      entry: this.entry === found ? node : this.entry,
      nodes: [...rewired, node.transitions(to(found))],
    });
  }

  private copy(changes: { id?: string; entry?: AiNode; nodes?: readonly AiNodeTransitions[] }): AiGraph {
    return new AiGraph(changes.id ?? this.id, {
      entry: changes.entry ?? this.entry,
      closer: this.closer,
      nodes: changes.nodes !== undefined ? [...changes.nodes] : [...this.declaredTransitions.values()],
      any: this.declaredAny,
      conditionTimeout: this.conditionTimeout,
    });
  }

  private listed(node: AiNode | string): AiNodeTransitions {
    const name = typeof node === "string" ? node : node.name;
    const found = this.nodes.get(name);
    const item = found !== undefined ? this.declaredTransitions.get(found) : undefined;
    if (found === undefined || item === undefined) {
      throw new AiGraphError(`${name}: no such node in graph ${this.id}`);
    }
    return item;
  }

  private static position(item: AiNodeTransitions, label: string | null): number {
    const labels = item.transitions.map((t) => aiTransitionNamed(t));
    const at = label === null ? -1 : labels.indexOf(label);
    if (at < 0) {
      throw new AiGraphError(
        `${item.node.name}: no transition is labelled '${label}'; its labels are [${labels.map((l) => `'${l}'`).join(", ")}]`,
      );
    }
    return at;
  }

  get anyEdges(): readonly AiEdge[] {
    return this.any;
  }

  describe(): string {
    return describe(this);
  }

  toMermaid(): string {
    return toMermaid(this);
  }

  edgesFrom(node: string): readonly AiEdge[] {
    return [...this.any, ...(this.edges.get(node) ?? [])];
  }


  async run(context: AiAgentContext, options: { step: AiGraphStep; start?: string | null }): Promise<AiGraphResult> {
    const step = options.step;
    try {
      return await this.walk(context, step, options.start ?? null);
    } catch (error) {
      const running = [...step.background];
      step.background.length = 0;
      if (running.length > 0) {
        step.cancellation.cancel("the run failed");
      }
      await Promise.allSettled(running.map((task) => task.promise));
      throw error;
    }
  }

  private async walk(context: AiAgentContext, step: AiGraphStep, start: string | null): Promise<AiGraphResult> {
    let current = context;
    let node = this.entry;
    let edgeId = ENTRY;
    if (start !== null) {
      const resumed = this.nodes.get(start);
      if (resumed === undefined || start === ASSISTANT_ROUTING.name) {
        throw new AiGraphError(`'${start}' is not a node of graph ${this.id} a turn can be resumed at`);
      }
      node = resumed;
      edgeId = RESUME;
      const asked = step.cancellation.requested;
      if (asked !== null) {
        return this.end(current, CANCEL, AiTurnOutcome.Canceled, step, { output: AiNodeOutput.canceled(asked) });
      }
      await announceSteers(step);
      if (step.steering.has(AiAgentCommandName.Redirect)) {
        current = await this.redirected(current, step);
        node = this.entry;
        edgeId = REDIRECT;
      }
    }
    let offers: readonly AiOffer[] = [];
    let routedFrom: string | null = null;
    for (;;) {
      await announceCancel(step);
      await announceSteers(step);
      if (node.spends) {
        const asked = step.cancellation.requested;
        if (asked !== null) {
          return this.end(current, CANCEL, AiTurnOutcome.Canceled, step, { output: AiNodeOutput.canceled(asked) });
        }
        if (node.name !== ASSISTANT_ROUTING.name) {
          await AiGraph.timeLimit(current, step);
          current = await AiGraph.injected(current, step);
        }
        const spent = await AiGraph.budget(current, step);
        if (spent !== null) {
          return this.end(current, BUDGET, AiTurnOutcome.Exhausted, step, { exhausted: spent });
        }
        current = AiGraph.stepped(current);
      }
      const handed: AiGraphStep = { ...step, enteredBy: edgeId, ending: null, offers, routedFrom };
      offers = [];
      routedFrom = null;
      const waitedFrom = aiGraphStepNow(step);
      let output = await node.invoke(node.inputFor(current), handed);
      if (node.holds) {
        const held = Math.round(aiGraphStepNow(step).getTime() - waitedFrom.getTime());
        current = aiAgentContextWithTurn(current, { spend: aiTurnSpendWithHeld(current.turn.spend, held) });
      }
      current = await appendMessages(current, output.messages, step);
      if (output.outcome === AiOutcome.Suspended) {
        const asked = step.cancellation.requested;
        if (asked !== null) {
          return this.end(current, CANCEL, AiTurnOutcome.Canceled, step, { output: AiNodeOutput.canceled(asked) });
        }
        return this.suspended(current, node, output, step);
      }
      if (output.outcome === AiOutcome.Success && step.steering.has(AiAgentCommandName.Redirect)) {
        current = await this.redirected(current, step);
        node = this.entry;
        edgeId = REDIRECT;
        offers = [];
        routedFrom = null;
        continue;
      }
      if (AiGraph.answeredWhileInjected(node, output, current, step)) {
        edgeId = STEERED;
        offers = [];
        routedFrom = null;
        continue;
      }
      const move: AiMove = { context: current, node, step, now: aiGraphStepNow(step) };
      let chosen: Choice | null;
      try {
        chosen = await this.chosen(node, move, output.outcome);
      } catch (error) {
        if (!(error instanceof AiConditionError)) {
          throw error;
        }
        const failure = aiCallError({
          kind: AiCallErrorKind.Request,
          code: AiErrorCode.RoutingFailed,
          message: `after ${node.name}, ${error.edge ?? "a transition"}: ${error.message}`,
          retryable: false,
        });
        output = AiNodeOutput.failed(failure);
        return this.end(current, error.edge ?? node.name, AiTurnOutcome.Failed, step, { output });
      }
      if (chosen === null) {
        throw new AiGraphError(`no transition out of ${node.name} passed`);
      }
      edgeId = chosen.edge.id;
      const target = this.resolved(chosen.edge.route.target, current);
      await this.routed(current, node, chosen, step, target);
      if (chosen.offers.length > 0) {
        offers = chosen.offers;
        routedFrom = node.name;
      }
      if (target instanceof AiEnd) {
        return this.end(current, edgeId, target.outcome, step, { output });
      }
      node = target;
    }
  }

  private async chosen(node: AiNode, move: AiMove, outcome: AiOutcome): Promise<Choice | null> {
    if (node.name === ASSISTANT_ROUTING.name) {
      return this.afterRouting(move, outcome);
    }
    const assisted = move.step.routing === AiGraphRouting.Assistant && this.offered.has(node.name);
    let available: readonly AiOffer[] | null = null;
    const first = this.any[0] as AiEdge;
    for (const candidate of [...this.any, ...(this.edges.get(node.name) ?? [])]) {
      if (candidate.kind === AiEdgeKind.Outcome) {
        if (candidate.outcome !== outcome) {
          continue;
        }
      } else if (outcome !== AiOutcome.Success && !(outcome === AiOutcome.Canceled && candidate === first)) {
        continue;
      }
      try {
        switch (candidate.kind) {
          case AiEdgeKind.Offer:
            continue;
          case AiEdgeKind.OfferRule:
            if (assisted) {
              available = available ?? (await this.available(node, move));
              if (available.length > 0) {
                continue;
              }
            }
            if (await aiRoutePasses(candidate.route, move, this.conditionTimeout)) {
              return ruled(candidate);
            }
            break;
          case AiEdgeKind.Assist:
            if (assisted) {
              available = available ?? (await this.available(node, move));
              if (available.length > 0) {
                return choice(candidate, AiChoiceBy.Assistant, available);
              }
            }
            break;
          case AiEdgeKind.Rule:
          case AiEdgeKind.Default:
          case AiEdgeKind.Outcome:
            if (await aiRoutePasses(candidate.route, move, this.conditionTimeout)) {
              return ruled(candidate);
            }
            break;
          case AiEdgeKind.AssistExit:
            break;
          default:
            assertNever(candidate, "edge kind");
        }
      } catch (error) {
        if (error instanceof AiConditionError) {
          error.edge = candidate.id;
        }
        throw error;
      }
    }
    return null;
  }

  private resolved(target: AiTarget, context: AiAgentContext): AiNode | AiEnd {
    if (!(target instanceof AiBack)) {
      return target;
    }
    const generated = latest(context.turn.messages, AiGeneratedExtension);
    const caller = generated !== null && generated.node ? this.nodes.get(generated.node) : undefined;
    if (caller === undefined) {
      throw new AiGraphError("BACK has no node to go back to: no model node has made a call this turn");
    }
    return caller;
  }

  private async available(node: AiNode, move: AiMove): Promise<readonly AiOffer[]> {
    if (exhaustedBy(move.context, move.now) !== null) {
      return [];
    }
    const found: AiOffer[] = [];
    for (const candidate of this.offered.get(node.name) ?? []) {
      const when = candidate.route.when;
      try {
        if (when === null || (await when.evaluate(move, this.conditionTimeout))) {
          found.push({ label: candidate.label, text: candidate.offer });
        }
      } catch (error) {
        if (error instanceof AiConditionError) {
          error.edge = candidate.id;
        }
        throw error;
      }
    }
    return found;
  }

  private async afterRouting(move: AiMove, outcome: AiOutcome): Promise<Choice | null> {
    const first = this.any[0] as AiEdge;
    for (const candidate of [first, ...(this.edges.get(ASSISTANT_ROUTING.name) ?? [])]) {
      if (candidate.kind === AiEdgeKind.Outcome ? candidate.outcome !== outcome : candidate !== first) {
        continue;
      }
      try {
        if (await aiRoutePasses(candidate.route, move, this.conditionTimeout)) {
          return choice(candidate);
        }
      } catch (error) {
        if (error instanceof AiConditionError) {
          error.edge = candidate.id;
        }
        throw error;
      }
    }
    const routed = latest(move.context.turn.messages, AiRoutedExtension);
    if (routed === null) {
      throw new AiGraphError("assistant_routing finished without recording where it sent the turn");
    }
    if (routed.chosen !== null) {
      const exit = this.exits.get(exitKey(routed.source, routed.chosen));
      if (exit !== undefined) {
        return choice(exit, AiChoiceBy.Assistant);
      }
    }
    const source = this.nodes.get(routed.source) as AiNode;
    const asRuled: AiMove = { context: move.context, node: source, step: move.step, now: move.now };
    for (const candidate of this.edges.get(source.name) ?? []) {
      if (!aiEdgeIsRule(candidate)) {
        continue;
      }
      try {
        if (await aiRoutePasses(candidate.route, asRuled, this.conditionTimeout)) {
          return ruled(candidate);
        }
      } catch (error) {
        if (error instanceof AiConditionError) {
          error.edge = candidate.id;
        }
        throw error;
      }
    }
    return null;
  }

  private async routed(
    context: AiAgentContext,
    node: AiNode,
    chosen: Choice,
    step: AiGraphStep,
    target: AiNode | AiEnd,
  ): Promise<void> {
    const taken = chosen.edge;
    const condition = taken.route.when !== null ? taken.route.when.describe() : null;
    await emitEvent(step, AiGraphRoutedEvent, {
      step: context.turn.spend.steps,
      fromNode: node.name,
      edge: taken.id,
      label: taken.label,
      toNode: target instanceof AiNode ? target.name : null,
      ends: target instanceof AiEnd ? target.outcome : null,
      condition,
      by: chosen.by,
    });
  }

  private static async budget(context: AiAgentContext, step: AiGraphStep): Promise<AiBudgetDimension | null> {
    const now = aiGraphStepNow(step);
    const spent = exhaustedBy(context, now);
    await emitEvent(step, AiBudgetCheckedEvent, {
      step: context.turn.spend.steps,
      remaining: budgetRemaining(context, now),
      spent,
    });
    return spent;
  }

  private static stepped(context: AiAgentContext): AiAgentContext {
    return aiAgentContextWithTurn(context, { spend: aiTurnSpendWithStep(context.turn.spend) });
  }

  private static answeredWhileInjected(
    node: AiNode,
    output: AiNodeOutput,
    context: AiAgentContext,
    step: AiGraphStep,
  ): boolean {
    return (
      output.outcome === AiOutcome.Success &&
      node.spends &&
      node.name !== ASSISTANT_ROUTING.name &&
      aiMessagesOpenToolUseIds(context.messages).length === 0 &&
      step.steering.has(AiAgentCommandName.Inject)
    );
  }

  /** Submitted between nodes, so no running tool is interrupted. */
  private static async timeLimit(context: AiAgentContext, step: AiGraphStep): Promise<void> {
    if (aiMessagesOpenToolUseIds(context.messages).length > 0 || !timeLimitDue(context, aiGraphStepNow(step))) {
      return;
    }
    const message = aiMessageFromText(AiRole.USER, TIME_LIMIT_TEXT, { id: step.ids() });
    step.steering.submit(aiSteer(AiAgentCommandName.Inject, message, { by: "system:time_limit" }));
    await announceSteers(step);
  }

  private static async injected(context: AiAgentContext, step: AiGraphStep): Promise<AiAgentContext> {
    if (aiMessagesOpenToolUseIds(context.messages).length > 0 || !step.steering.has(AiAgentCommandName.Inject)) {
      return context;
    }
    let current = context;
    for (const steer of step.steering.take(AiAgentCommandName.Inject)) {
      current = await appendMessages(current, [steer.message], step, { source: AiMessageSource.Steer });
      await emitEvent(step, AiControlAppliedEvent, {
        commandId: steer.commandId ?? step.ids(),
        command: steer.command,
        atBoundary: AiBoundary.BeforeModel,
        by: steer.by,
        ref: steer.ref,
        messageId: current.messages[current.messages.length - 1]?.id ?? null,
      });
    }
    return current;
  }

  private async redirected(context: AiAgentContext, step: AiGraphStep): Promise<AiAgentContext> {
    const steers = step.steering.take(AiAgentCommandName.Redirect);
    const why = `redirected: ${steers[0]?.reason || "the request changed"}`;
    const closing: AiGraphStep = { ...step, enteredBy: REDIRECT, ending: aiEnding(why) };
    const closed = await this.closer.invoke(this.closer.inputFor(context), closing);
    let current = await appendMessages(context, closed.messages, step, { closing: true });
    for (const steer of steers) {
      current = await appendMessages(current, [steer.message], step, { source: AiMessageSource.Steer });
      await emitEvent(step, AiControlAppliedEvent, {
        commandId: steer.commandId ?? step.ids(),
        command: steer.command,
        atBoundary: AiBoundary.AfterNode,
        by: steer.by,
        ref: steer.ref,
        messageId: current.messages[current.messages.length - 1]?.id ?? null,
      });
    }
    return current;
  }

  private async suspended(
    context: AiAgentContext,
    node: AiNode,
    output: AiNodeOutput,
    step: AiGraphStep,
  ): Promise<AiGraphResult> {
    let current = await AiGraph.joined(context, step);
    const now = aiGraphStepNow(step);
    await settleSteers(step, "the turn suspended before the steer could be applied");
    const spend = aiTurnSpendWithElapsed(current.turn.spend, Math.round(elapsedSeconds(current, now) * 1000));
    current = aiAgentContextWithTurn(current, { spend });
    const due = output.waiting.map((w) => w.deadline).filter((deadline): deadline is Date => deadline !== null);
    await emitEvent(step, AiTurnSuspendedEvent, {
      node: node.name,
      step: current.turn.spend.steps,
      waiting: output.waiting,
      deadline: due.length > 0 ? new Date(Math.min(...due.map((d) => d.getTime()))) : null,
      spend,
    });
    const turn = current.turn;
    const suspension: AiSuspension = {
      node: node.name,
      since: now,
      waiting: output.waiting,
      turnId: turn.turnId,
      startedAt: turn.startedAt,
      turnStart: current.messages.length - turn.messages.length,
      userMessageId: turn.messages[0]?.id ?? "",
      spend,
      caller: turn.caller,
      conversationId: current.conversationId,
      seq: step.emit.seq,
    } as AiSuspension;
    return {
      ...AiTurnEnd.suspended(suspension, `waiting on ${output.waiting.map((w) => w.ask.id).join(", ")}`),
      context: current,
      edge: `${node.name}.${AiOutcome.Suspended}`,
    };
  }

  private async end(
    context: AiAgentContext,
    edgeId: string,
    status: AiTurnOutcome,
    step: AiGraphStep,
    options: { output?: AiNodeOutput | null; exhausted?: AiBudgetDimension | null } = {},
  ): Promise<AiGraphResult> {
    const output = options.output ?? null;
    let exhausted = options.exhausted ?? null;
    await announceCancel(step);
    let current = await AiGraph.joined(context, step);
    let error: AiCallError | null = null;
    let reason: string | null = null;
    switch (status) {
      case AiTurnOutcome.Canceled:
        reason = (output !== null ? output.reason : null) || step.cancellation.requested || "canceled";
        break;
      case AiTurnOutcome.Exhausted:
        exhausted = exhausted ?? exhaustedBy(current, aiGraphStepNow(step)) ?? AiBudgetDimension.Steps;
        reason = `${exhausted} spent`;
        break;
      case AiTurnOutcome.Failed:
        error = output !== null && output.error !== null ? output.error : failedBy(edgeId);
        break;
      case AiTurnOutcome.Completed:
      case AiTurnOutcome.Suspended:
        break;
      default:
        assertNever(status, "turn outcome");
    }
    const cause =
      (output !== null ? output.cause : null) ??
      safeCauseOfEnd(status, {
        source: sourceOf(edgeId),
        exhaustedBy: exhausted,
        error,
        reason,
        context: current,
        now: aiGraphStepNow(step),
      });
    const why = reason || (error !== null ? error.message : null) || status;
    const closing: AiGraphStep = {
      ...step,
      enteredBy: edgeId,
      ending: aiEnding(why, aiEndingKindOf(status)),
    };
    const closed = await this.closer.invoke(this.closer.inputFor(current), closing);
    current = await appendMessages(current, closed.messages, step, { closing: true });
    await settleCancel(step, status);
    await settleSteers(step, `the turn ended ${status} before the steer could be applied`);
    const ended = aiTurnEndOf(status, {
      error,
      exhaustedBy: exhausted,
      reason: reason || (error !== null ? error.message : null),
      cause,
    });
    return { ...ended, context: current, edge: edgeId };
  }

  private static async joined(context: AiAgentContext, step: AiGraphStep): Promise<AiAgentContext> {
    if (step.background.length === 0) {
      return context;
    }
    const running = [...step.background];
    step.background.length = 0;
    const outputs = await Promise.allSettled(running.map((task) => task.promise));
    let current = context;
    for (const [index, settled] of outputs.entries()) {
      const task = running[index] as (typeof running)[number];
      if (settled.status === "rejected") {
        if (settled.reason instanceof AiCommitError) {
          throw settled.reason;
        }
        log.exception(`${task.name}, run alongside turn ${step.emit.turnId}, threw`, settled.reason);
        continue;
      }
      const output = settled.value;
      if (output.outcome !== AiOutcome.Success) {
        console.debug(`${task.name}, run alongside, ended ${output.outcome}: ${output.error?.message ?? output.reason}`);
      }
      current = await appendMessages(current, output.messages, step);
    }
    return current;
  }


  private transitionEdges(node: AiNode, transitions: readonly AiTransition[], problems: string[]): readonly AiEdge[] {
    const name = node.name;
    const found: AiEdge[] = [];
    for (const [outcome, ending] of ENDS_BY_OUTCOME) {
      found.push(outcomeEdge(`${name}.${outcome}`, aiRoute(ending, { label: outcome }), outcome));
    }
    const last = transitions[transitions.length - 1];
    if (last === undefined) {
      problems.push(`${name}: it has no transitions`);
    } else if (last.when !== null) {
      problems.push(
        `${name}: its last transition ('${aiTransitionNamed(last)}') must have no \`when\`, or nothing is taken when none passes`,
      );
    }
    const labels = new Set<string>();
    const offers = transitions.some((t) => t.offer !== null);
    for (const [index, transition] of transitions.entries()) {
      const label = aiTransitionNamed(transition);
      const isLast = index === transitions.length - 1;
      if (labels.has(label)) {
        problems.push(`${name}: two transitions are labelled '${label}'`);
      }
      labels.add(label);
      const target = transition.target;
      if (transition.offer !== null) {
        if (isLast) {
          problems.push(`${name}: its default ('${label}') is what is taken when nothing else is: not an offer`);
        }
        if (!OFFER_LABEL.test(label)) {
          problems.push(`${name}: an offered label is a token (${OFFER_LABEL.source}), not '${label}'`);
        }
        if (target instanceof AiEnd && target.outcome !== AiTurnOutcome.Completed) {
          problems.push(`${name}: '${label}' offers an ending that is ${target.outcome}; only completed`);
        }
      }
      if (offers && isLast) {
        found.push({ id: `${name}.assist`, route: aiRoute(ASSISTANT_ROUTING, { label: "assist" }), label: "assist", kind: AiEdgeKind.Assist });
      }
      const route = aiRoute(target, { when: transition.when, label });
      found.push(transitionEdge(`${name}.${label}`, route, label, transition, isLast));
    }
    return found;
  }

  private routingEdges(): readonly AiEdge[] {
    const name = ASSISTANT_ROUTING.name;
    const found: AiEdge[] = ENDS_BY_OUTCOME.map(([outcome, ending]) =>
      outcomeEdge(`${name}.${outcome}`, aiRoute(ending, { label: outcome }), outcome),
    );
    for (const source of this.offered.keys()) {
      for (const candidate of this.edges.get(source) ?? []) {
        switch (candidate.kind) {
          case AiEdgeKind.Offer:
          case AiEdgeKind.OfferRule: {
            const exit: AiEdge = {
              id: `${name}.${source}.${candidate.label}`,
              route: aiRoute(candidate.route.target, { label: candidate.label }),
              label: candidate.label,
              kind: AiEdgeKind.AssistExit,
              source,
            };
            this.exits.set(exitKey(source, candidate.label), exit);
            found.push(exit);
            break;
          }
          case AiEdgeKind.Default:
            found.push({
              id: `${name}.${source}.default`,
              route: aiRoute(candidate.route.target, { label: "default" }),
              label: "default",
              kind: AiEdgeKind.AssistExit,
              source,
            });
            break;
          case AiEdgeKind.Rule:
          case AiEdgeKind.Assist:
          case AiEdgeKind.AssistExit:
          case AiEdgeKind.Outcome:
            break;
          default:
            assertNever(candidate, "edge kind");
        }
      }
    }
    return found;
  }

  private build(): void {
    const problems: string[] = [];
    const register = (node: AiNode): void => {
      const known = this.nodes.get(node.name);
      if (known !== undefined && known !== node) {
        problems.push(`two nodes are named '${node.name}'`);
      }
      this.nodes.set(node.name, node);
    };
    register(this.entry);
    for (const [node, item] of this.declaredTransitions) {
      register(node);
      for (const transition of item.transitions) {
        if (transition.target instanceof AiNode) {
          register(transition.target);
        }
      }
    }
    for (const transition of this.declaredAny) {
      if (transition.target instanceof AiNode) {
        register(transition.target);
      }
    }
    if (this.nodes.has(this.closer.name)) {
      problems.push(`the closer '${this.closer.name}' is not a node of the graph: it runs before every end`);
    }
    const anyLabels = this.declaredAny.map((t) => aiTransitionNamed(t));
    for (const label of [...new Set(anyLabels)].sort()) {
      if (anyLabels.filter((other) => other === label).length > 1) {
        problems.push(`two any-node transitions are labelled '${label}'`);
      }
    }
    for (const t of this.declaredAny) {
      if (t.offer !== null) {
        problems.push(`any.${aiTransitionNamed(t)}: an any-node transition cannot be an offer`);
      }
    }
    const offered = new Map<string, readonly AiOfferEdge[]>();
    for (const [name, node] of this.nodes) {
      const item = this.declaredTransitions.get(node);
      const own = this.transitionEdges(node, item !== undefined ? item.transitions : [], problems);
      this.edges.set(name, own);
      offered.set(
        name,
        own.filter(isOfferEdge),
      );
    }
    this.offered = new Map([...offered].filter(([, found]) => found.length > 0));
    if (this.offered.size > 0) {
      if (this.nodes.has(ASSISTANT_ROUTING.name)) {
        problems.push(`a node is named '${ASSISTANT_ROUTING.name}', which is the engine's own`);
      }
      this.nodes.set(ASSISTANT_ROUTING.name, ASSISTANT_ROUTING);
      this.edges.set(ASSISTANT_ROUTING.name, this.routingEdges());
    }

    const after = (name: string): string[] => {
      const next: string[] = [];
      for (const candidate of [...this.any.slice(1), ...(this.edges.get(name) ?? [])]) {
        const target = candidate.route.target;
        if (target instanceof AiNode) {
          next.push(target.name);
        } else if (target instanceof AiBack) {
          for (const [other, node] of this.nodes) {
            if (node.spends && node !== ASSISTANT_ROUTING) {
              next.push(other);
            }
          }
        }
      }
      return next;
    };

    const reachable = reach(this.entry.name, after);
    for (const name of this.nodes.keys()) {
      if (!reachable.has(name)) {
        problems.push(`${name} cannot be reached from ${this.entry.name}`);
      }
    }
    const endsAnywhere = this.any.slice(1).some((candidate) => candidate.route.target instanceof AiEnd);
    const ending = new Set<string>();
    for (const [name, own] of this.edges) {
      if (endsAnywhere || own.some((e) => e.kind !== AiEdgeKind.Outcome && e.route.target instanceof AiEnd)) {
        ending.add(name);
      }
    }
    for (const name of this.nodes.keys()) {
      const reached = reach(name, after);
      if (![...reached].some((other) => ending.has(other))) {
        problems.push(`${name} cannot reach an ending`);
      }
    }
    if (problems.length > 0) {
      throw new AiGraphError(`graph ${this.id} would not run as drawn:\n  ${[...new Set(problems)].join("\n  ")}`);
    }
  }
}

function exitKey(source: string, label: string): string {
  return `${source}\u0000${label}`;
}

function sourceOf(edgeId: string): string {
  if (edgeId === BUDGET) {
    return "graph.budget";
  }
  if (edgeId === CANCEL) {
    return "graph.cancel";
  }
  const dot = edgeId.lastIndexOf(".");
  const node = dot >= 0 ? edgeId.slice(0, dot) : "";
  const outcome = dot >= 0 ? edgeId.slice(dot + 1) : edgeId;
  if (node && Object.values(AiOutcome).includes(outcome as AiOutcome)) {
    return `node:${node}`;
  }
  return `graph.edge:${edgeId}`;
}

function failedBy(edgeId: string): AiCallError {
  return aiCallError({
    kind: AiCallErrorKind.Request,
    code: AiErrorCode.Failed,
    message: `edge ${edgeId} ended the run`,
    retryable: false,
  });
}

function reach(start: string, after: (name: string) => Iterable<string>): Set<string> {
  const seen = new Set<string>([start]);
  const queue: string[] = [start];
  while (queue.length > 0) {
    for (const next of after(queue.shift() as string)) {
      if (!seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return seen;
}
