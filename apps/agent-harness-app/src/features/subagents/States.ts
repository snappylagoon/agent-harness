import type { MethodResult } from "@agent-harness/client-sdk";

import { ATTENTION_TEXT } from "../attention/Attention";
import { isArchived } from "../sessions/Edit";
import { formatTokens, formatUsd } from "../../lib/Format";
import { DelegateState, DelegateStateCause, assertNever, delegateState } from "@agent-harness/client-sdk";
import { SessionActivity } from "@agent-harness/protocol";


export type SubAgent = MethodResult<"sessions.children">["items"][number];


export type AgentView = { readonly state: DelegateState; readonly cause: DelegateStateCause | null };

export function stateOf(child: Pick<SubAgent, "turnState" | "pendingApprovals" | "endedAt">, now: Date = new Date()): AgentView {
  return delegateState({ turnState: child.turnState, pendingApprovals: child.pendingApprovals, endedAt: child.endedAt, viewedAt: null, lastEventAt: null, now });
}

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

export type ShownState = { readonly label: string; readonly mark: Mark };

/**
 * A sub-agent's state as a row shows it. Only activity spins: a working state without any is a clock.
 * A running turn reads Working; background work replaces Working, Done and Idle, and leaves a failure or an ask as it is.
 */
export function shownState(view: AgentView, activity: SessionActivity | undefined): ShownState {
  const mark = markOf(view);
  const own = { label: labelOf(view), mark: mark === Mark.Spinner ? Mark.Clock : mark };
  if (activity === undefined || view.state === DelegateState.Blocked) {
    return own;
  }
  if (activity === SessionActivity.Turn) {
    return { label: labelOf({ state: DelegateState.Working, cause: null }), mark: Mark.Spinner };
  }
  return view.state === DelegateState.Unknown ? own : { label: ATTENTION_TEXT.backgroundWork, mark: Mark.Spinner };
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


const CAUSE_ORDER: readonly DelegateStateCause[] = [
  DelegateStateCause.Failed,
  DelegateStateCause.Exhausted,
  DelegateStateCause.TimedOut,
  DelegateStateCause.Canceled,
  DelegateStateCause.Stale,
];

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

export const subAgentNoun = (count: number): string => (count === 1 ? "sub-agent" : "sub-agents");
export const countLabel = (count: number): string => `${count} ${subAgentNoun(count)}`;


export function partitionArchived<T extends Pick<SubAgent, "createdAt" | "id" | "state">>(children: readonly T[]): { readonly live: T[]; readonly archived: T[] } {
  return {
    live: orderSubAgents(children.filter((child) => !isArchived(child))),
    archived: orderSubAgents(children.filter(isArchived)).reverse(),
  };
}

export function orderSubAgents<T extends Pick<SubAgent, "createdAt" | "id">>(children: readonly T[]): T[] {
  return [...children].sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}


export const Expand = { Collapsed: "collapsed", Expanded: "expanded" } as const;
export type Expand = (typeof Expand)[keyof typeof Expand];

export const Load = { Idle: "idle", Loading: "loading", Failed: "failed", Loaded: "loaded" } as const;
export type Load = (typeof Load)[keyof typeof Load];

export type NodeBody =
  | { readonly kind: "leaf" }
  | { readonly kind: "collapsed" }
  | { readonly kind: "loading" }
  | { readonly kind: "failed" }
  | { readonly kind: "open" };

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

export const toggled = (expand: Expand): Expand => (expand === Expand.Collapsed ? Expand.Expanded : Expand.Collapsed);

export function taskOf(child: Pick<SubAgent, "title" | "agentRef">): string {
  const title = child.title ?? "";
  const prefix = `${child.agentRef}: `;
  const task = title.startsWith(prefix) ? title.slice(prefix.length) : title;
  return task === "" ? "Untitled task" : task;
}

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

export function summaryLine(counts: Readonly<Record<DelegateState, number>>): string {
  return (Object.values(DelegateState) as DelegateState[])
    .filter((state) => counts[state] > 0)
    .map((state) => `${counts[state]} ${SUMMARY_WORDS[state]}`)
    .join(", ");
}
