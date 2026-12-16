import type { MethodResult } from "@agent-harness/client-sdk";

import { isArchived } from "../sessions/Edit";
import { formatTokens, formatUsd } from "../../lib/Format";
import { DelegateState, DelegateStateCause, assertNever, delegateState } from "@agent-harness/client-sdk";

// The state machines of the sub-agent menu (docs/specs/CHAT_COMPOSER_PLAN.md, 4.2; the states: docs/AGENT_SESSIONS.md, "Agent states"), pure
// and exhaustive: a sub-agent is in one of the five states of `delegateState` (shared with the server), a node of the tree is one of five
// bodies, and a roll-up says what a group of them shows on the chip. Every `switch` ends in `assertNever`; a test walks every value.

/** What `sessions.children` lists: the child session and how its work stands. */
export type SubAgent = MethodResult<"sessions.children">["items"][number];

// ── one sub-agent ────────────────────────────────────────────────────────────────

/** A state and, for `unknown`, why. */
export type AgentView = { readonly state: DelegateState; readonly cause: DelegateStateCause | null };

/**
 * The state of one listed child, by the shared function. `sessions.children` does not carry when the person last opened it, so a final
 * answer reads as unseen here; the batched `sessions.delegates` read carries `agentState` with the seen marker.
 */
export function stateOf(child: Pick<SubAgent, "turnState" | "pendingApprovals" | "endedAt">, now: Date = new Date()): AgentView {
  return delegateState({ turnState: child.turnState, pendingApprovals: child.pendingApprovals, endedAt: child.endedAt, viewedAt: null, lastEventAt: null, now });
}

/** Nothing more will happen to it without a person: the polling can stop. A delegate with no turn yet, or gone quiet, may still move. */
export function isFinished(view: AgentView): boolean {
  switch (view.state) {
    case DelegateState.Working:
    case DelegateState.Blocked:
      return false;
    case DelegateState.Done:
    case DelegateState.Idle:
      return true;
    case DelegateState.Unknown:
      return view.cause !== DelegateStateCause.NoTurn && view.cause !== DelegateStateCause.Stale;
    default:
      return assertNever(view.state, "agent state");
  }
}

/** The words of the badge. */
export function labelOf(view: AgentView): string {
  switch (view.state) {
    case DelegateState.Working:
      return "Working";
    case DelegateState.Blocked:
      return "Needs you";
    case DelegateState.Done:
      return "Done (unseen)";
    case DelegateState.Idle:
      return "Idle";
    case DelegateState.Unknown:
      return unknownLabel(view.cause);
    default:
      return assertNever(view.state, "agent state");
  }
}

function unknownLabel(cause: DelegateStateCause | null): string {
  switch (cause) {
    case DelegateStateCause.Failed:
      return "Failed";
    case DelegateStateCause.Exhausted:
      return "Out of steps";
    case DelegateStateCause.TimedOut:
      return "Timed out";
    case DelegateStateCause.Canceled:
      return "Canceled";
    case DelegateStateCause.NoTurn:
      return "No turn";
    case DelegateStateCause.Stale:
      return "Stale";
    case null:
      return "Unknown";
    default:
      return assertNever(cause, "agent state cause");
  }
}

/** The mark that goes with the badge (`spinner` animates), so a state is never told by colour alone. */
export const Mark = { Clock: "clock", Spinner: "spinner", Shield: "shield", Check: "check", Dot: "dot", Cross: "cross", Ban: "ban" } as const;
export type Mark = (typeof Mark)[keyof typeof Mark];

export function markOf(view: AgentView): Mark {
  switch (view.state) {
    case DelegateState.Working:
      return Mark.Spinner;
    case DelegateState.Blocked:
      return Mark.Shield;
    case DelegateState.Done:
      return Mark.Check;
    case DelegateState.Idle:
      return Mark.Dot;
    case DelegateState.Unknown:
      return unknownMark(view.cause);
    default:
      return assertNever(view.state, "agent state");
  }
}

function unknownMark(cause: DelegateStateCause | null): Mark {
  switch (cause) {
    case DelegateStateCause.Failed:
    case DelegateStateCause.Exhausted:
    case DelegateStateCause.TimedOut:
      return Mark.Cross;
    case DelegateStateCause.Canceled:
      return Mark.Ban;
    case DelegateStateCause.NoTurn:
    case DelegateStateCause.Stale:
    case null:
      return Mark.Clock;
    default:
      return assertNever(cause, "agent state cause");
  }
}

// ── a group of them: the chip ────────────────────────────────────────────────────

/** The causes in the order a group shows them: a failure before a cancel before a silence. */
const CAUSE_ORDER: readonly DelegateStateCause[] = [
  DelegateStateCause.Failed,
  DelegateStateCause.Exhausted,
  DelegateStateCause.TimedOut,
  DelegateStateCause.Canceled,
  DelegateStateCause.Stale,
];

/**
 * What the chip shows for a group: a person's attention first (blocked), then work in progress (a delegate with no turn yet is about to
 * start), then an unknown one (its cause), then done (unseen), else idle. An empty group has no state: the chip is not shown.
 */
export function rollup(views: readonly AgentView[]): AgentView | null {
  if (views.length === 0) {
    return null;
  }
  const has = (state: DelegateState): boolean => views.some((view) => view.state === state);
  if (has(DelegateState.Blocked)) {
    return { state: DelegateState.Blocked, cause: null };
  }
  if (has(DelegateState.Working) || views.some((view) => view.cause === DelegateStateCause.NoTurn)) {
    return { state: DelegateState.Working, cause: null };
  }
  const cause = CAUSE_ORDER.find((one) => views.some((view) => view.cause === one));
  if (cause !== undefined) {
    return { state: DelegateState.Unknown, cause };
  }
  return { state: has(DelegateState.Done) ? DelegateState.Done : DelegateState.Idle, cause: null };
}

/** "1 sub-agent", "2 sub-agents". */
export const subAgentNoun = (count: number): string => (count === 1 ? "sub-agent" : "sub-agents");
export const countLabel = (count: number): string => `${count} ${subAgentNoun(count)}`;

// ── order ────────────────────────────────────────────────────────────────────────

/** The live children oldest first, and the archived ones (a closed session) newest first: an archived child is shown only in its lead's "Archived" group. */
export function partitionArchived<T extends Pick<SubAgent, "createdAt" | "id" | "state">>(children: readonly T[]): { readonly live: T[]; readonly archived: T[] } {
  return {
    live: orderSubAgents(children.filter((child) => !isArchived(child))),
    archived: orderSubAgents(children.filter(isArchived)).reverse(),
  };
}

/** Oldest first (the order work was handed out in); ties by id, so two looks never swap rows. */
export function orderSubAgents<T extends Pick<SubAgent, "createdAt" | "id">>(children: readonly T[]): T[] {
  return [...children].sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

// ── one node of the tree ─────────────────────────────────────────────────────────

export const Expand = { Collapsed: "collapsed", Expanded: "expanded" } as const;
export type Expand = (typeof Expand)[keyof typeof Expand];

/** What the reading of a node's children is. */
export const Load = { Idle: "idle", Loading: "loading", Failed: "failed", Loaded: "loaded" } as const;
export type Load = (typeof Load)[keyof typeof Load];

/** What is under a node. */
export type NodeBody =
  | { readonly kind: "leaf" }
  | { readonly kind: "collapsed" }
  | { readonly kind: "loading" }
  | { readonly kind: "failed" }
  | { readonly kind: "open" };

/** A node with no children has no body; one with children is closed, or open and reading, failed, or showing them. */
export function bodyOf(childCount: number, expand: Expand, load: Load): NodeBody {
  if (childCount === 0) {
    return { kind: "leaf" };
  }
  switch (expand) {
    case Expand.Collapsed:
      return { kind: "collapsed" };
    case Expand.Expanded:
      switch (load) {
        case Load.Idle:
        case Load.Loading:
          return { kind: "loading" };
        case Load.Failed:
          return { kind: "failed" };
        case Load.Loaded:
          return { kind: "open" };
        default:
          return assertNever(load, "load");
      }
    default:
      return assertNever(expand, "expand");
  }
}

/** A click on a node's chevron. */
export const toggled = (expand: Expand): Expand => (expand === Expand.Collapsed ? Expand.Expanded : Expand.Collapsed);

/** The task a child was given, from its title (`agent: task`): the agent's name is shown apart, so the prefix goes. */
export function taskOf(child: Pick<SubAgent, "title" | "agentRef">): string {
  const title = child.title ?? "";
  const prefix = `${child.agentRef}: `;
  const task = title.startsWith(prefix) ? title.slice(prefix.length) : title;
  return task === "" ? "Untitled task" : task;
}

/** "1 turn, 160 tokens, $0.0004": what the sub-agent has used, with only the parts that are known. */
export function usageLine(child: Pick<SubAgent, "turnCount" | "totalTokens" | "costUsd">): string {
  const parts = [`${child.turnCount} ${child.turnCount === 1 ? "turn" : "turns"}`];
  if (child.totalTokens > 0) {
    parts.push(`${formatTokens(child.totalTokens)} tokens`);
  }
  if (child.costUsd !== null) {
    parts.push(formatUsd(child.costUsd));
  }
  return parts.join(", ");
}

const SUMMARY_WORDS: Readonly<Record<DelegateState, string>> = {
  [DelegateState.Working]: "working",
  [DelegateState.Blocked]: "need you",
  [DelegateState.Done]: "done (unseen)",
  [DelegateState.Idle]: "idle",
  [DelegateState.Unknown]: "unknown",
};

/** "1 working, 1 need you, 2 done (unseen)": the states that have members, in the order of the state list. */
export function summaryLine(counts: Readonly<Record<DelegateState, number>>): string {
  return (Object.values(DelegateState) as DelegateState[])
    .filter((state) => counts[state] > 0)
    .map((state) => `${counts[state]} ${SUMMARY_WORDS[state]}`)
    .join(", ");
}
