import type { MethodResult } from "@agent-harness/client-sdk";

import { ATTENTION_TEXT } from "../attention/Attention";
import { isArchived } from "../sessions/Edit";
import { formatTokens, formatUsd } from "../../lib/Format";
import { DelegateState as SubagentState, DelegateStateCause as SubagentStateCause, assertNever, delegateState as subagentState } from "@agent-harness/client-sdk";
import { SessionActivity } from "@agent-harness/protocol";


export type SubAgent = MethodResult<"sessions.children">["items"][number];


export type AgentView = { readonly state: SubagentState; readonly cause: SubagentStateCause | null };

export function stateOf(child: Pick<SubAgent, "turnState" | "pendingApprovals" | "endedAt">, now: Date = new Date()): AgentView {
  return subagentState({ turnState: child.turnState, pendingApprovals: child.pendingApprovals, endedAt: child.endedAt, viewedAt: null, lastEventAt: null, now });
}

export function isFinished(view: AgentView): boolean {
  switch (view.state) {
    case SubagentState.Working:
    case SubagentState.Blocked:
      return false;
    case SubagentState.Done:
    case SubagentState.Idle:
      return true;
    case SubagentState.Unknown:
      return view.cause !== SubagentStateCause.NoTurn && view.cause !== SubagentStateCause.Stale;
    default:
      return assertNever(view.state, "agent state");
  }
}

export function labelOf(view: AgentView): string {
  switch (view.state) {
    case SubagentState.Working:
      return "Working";
    case SubagentState.Blocked:
      return "Needs you";
    case SubagentState.Done:
      return "Done (unseen)";
    case SubagentState.Idle:
      return "Idle";
    case SubagentState.Unknown:
      return unknownLabel(view.cause);
    default:
      return assertNever(view.state, "agent state");
  }
}

export type ShownState = { readonly label: string; readonly mark: Mark };

/**
 * A subagent's state as a row shows it. Only activity spins: a working state without any is a clock.
 * A running turn reads Working; background work replaces Working, Done and Idle, and leaves a failure or an ask as it is.
 */
export function shownState(view: AgentView, activity: SessionActivity | undefined): ShownState {
  const mark = markOf(view);
  const own = { label: labelOf(view), mark: mark === Mark.Spinner ? Mark.Clock : mark };
  if (activity === undefined || view.state === SubagentState.Blocked) {
    return own;
  }
  if (activity === SessionActivity.Turn) {
    return { label: labelOf({ state: SubagentState.Working, cause: null }), mark: Mark.Spinner };
  }
  return view.state === SubagentState.Unknown ? own : { label: ATTENTION_TEXT.backgroundWork, mark: Mark.Spinner };
}

function unknownLabel(cause: SubagentStateCause | null): string {
  switch (cause) {
    case SubagentStateCause.Failed:
      return "Failed";
    case SubagentStateCause.Exhausted:
      return "Out of steps";
    case SubagentStateCause.TimedOut:
      return "Timed out";
    case SubagentStateCause.Canceled:
      return "Canceled";
    case SubagentStateCause.NoTurn:
      return "No turn";
    case SubagentStateCause.Stale:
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
    case SubagentState.Working:
      return Mark.Spinner;
    case SubagentState.Blocked:
      return Mark.Shield;
    case SubagentState.Done:
      return Mark.Check;
    case SubagentState.Idle:
      return Mark.Dot;
    case SubagentState.Unknown:
      return unknownMark(view.cause);
    default:
      return assertNever(view.state, "agent state");
  }
}

function unknownMark(cause: SubagentStateCause | null): Mark {
  switch (cause) {
    case SubagentStateCause.Failed:
    case SubagentStateCause.Exhausted:
    case SubagentStateCause.TimedOut:
      return Mark.Cross;
    case SubagentStateCause.Canceled:
      return Mark.Ban;
    case SubagentStateCause.NoTurn:
    case SubagentStateCause.Stale:
    case null:
      return Mark.Clock;
    default:
      return assertNever(cause, "agent state cause");
  }
}


const CAUSE_ORDER: readonly SubagentStateCause[] = [
  SubagentStateCause.Failed,
  SubagentStateCause.Exhausted,
  SubagentStateCause.TimedOut,
  SubagentStateCause.Canceled,
  SubagentStateCause.Stale,
];

export function rollup(views: readonly AgentView[]): AgentView | null {
  if (views.length === 0) {
    return null;
  }
  const has = (state: SubagentState): boolean => views.some((view) => view.state === state);
  if (has(SubagentState.Blocked)) {
    return { state: SubagentState.Blocked, cause: null };
  }
  if (has(SubagentState.Working) || views.some((view) => view.cause === SubagentStateCause.NoTurn)) {
    return { state: SubagentState.Working, cause: null };
  }
  const cause = CAUSE_ORDER.find((one) => views.some((view) => view.cause === one));
  if (cause !== undefined) {
    return { state: SubagentState.Unknown, cause };
  }
  return { state: has(SubagentState.Done) ? SubagentState.Done : SubagentState.Idle, cause: null };
}

export const subAgentNoun = (count: number): string => (count === 1 ? "subagent" : "subagents");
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

const SUMMARY_WORDS: Readonly<Record<SubagentState, string>> = {
  [SubagentState.Working]: "working",
  [SubagentState.Blocked]: "need you",
  [SubagentState.Done]: "done (unseen)",
  [SubagentState.Idle]: "idle",
  [SubagentState.Unknown]: "unknown",
};

export function summaryLine(counts: Readonly<Record<SubagentState, number>>): string {
  return (Object.values(SubagentState) as SubagentState[])
    .filter((state) => counts[state] > 0)
    .map((state) => `${counts[state]} ${SUMMARY_WORDS[state]}`)
    .join(", ");
}
