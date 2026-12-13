import type { MethodResult } from "@agent-harness/client-sdk";
import { DelegateState } from "@agent-harness/client-sdk";

import { labelOf, markOf } from "../subagents/States";
import type { AgentView, Mark } from "../subagents/States";

// The pure part of the sidebar's Agents pane (docs/specs/PROJECT_WORKSPACE_PLAN.md, 3.4): the rows of `sessions.delegates`, what each shows and
// the order they are shown in. The state words and marks are the sub-agent menu's own (`features/subagents/States.ts`).

/** One delegate as `sessions.delegates` lists it; `issue` is the number of the issue it works on, once the wire says so. */
export type DelegateItem = MethodResult<"sessions.delegates">["items"][number] & { readonly issue?: number | null };

export type AgentRowView = {
  readonly id: string;
  /** The chat that started it (the orchestrator's), null when the wire does not say. */
  readonly parentId: string | null;
  /** The agent's name. */
  readonly name: string;
  /** The first line of the task, cut. */
  readonly task: string;
  /** The title of the chat that started it. */
  readonly chat: string;
  readonly issue: number | null;
  readonly view: AgentView;
  readonly label: string;
  readonly mark: Mark;
};

export const TASK_CHARS = 80;

/** The first non-empty line, cut to `TASK_CHARS` with an ellipsis. */
export function taskLine(task: string): string {
  const first = task.split("\n").find((line) => line.trim() !== "")?.trim() ?? "";
  return first.length > TASK_CHARS ? `${first.slice(0, TASK_CHARS - 1)}…` : first;
}

export function rowView(item: DelegateItem): AgentRowView {
  const view: AgentView = { state: item.agentState, cause: item.agentStateCause };
  return {
    id: item.id,
    parentId: item.parentSessionId ?? null,
    name: item.agentRef,
    task: taskLine(item.task),
    chat: item.parentTitle ?? "Untitled chat",
    issue: item.issue ?? null,
    view,
    label: labelOf(view),
    mark: markOf(view),
  };
}

/** Blocked first (a person is needed), then working, done, idle, unknown. */
const ORDER: readonly DelegateState[] = [DelegateState.Blocked, DelegateState.Working, DelegateState.Done, DelegateState.Idle, DelegateState.Unknown];

/** By state in that order, then the most recently updated first; ties by id so two looks never swap rows. */
export function sortAgents<T extends Pick<DelegateItem, "id" | "agentState" | "updatedAt">>(items: readonly T[]): T[] {
  return [...items].sort(
    (a, b) =>
      ORDER.indexOf(a.agentState) - ORDER.indexOf(b.agentState) ||
      (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

// ── the state filter ─────────────────────────────────────────────────────────────

/** The states a person can filter by, in the order the filter lists them. */
export const FILTER_STATES: readonly DelegateState[] = [DelegateState.Working, DelegateState.Blocked, DelegateState.Done, DelegateState.Idle, DelegateState.Unknown];

/** The words of the filter's options (the row's own badge word can be finer, e.g. "Needs you"). */
export const FILTER_LABELS: Readonly<Record<DelegateState, string>> = {
  [DelegateState.Working]: "Working",
  [DelegateState.Blocked]: "Blocked",
  [DelegateState.Done]: "Done",
  [DelegateState.Idle]: "Idle",
  [DelegateState.Unknown]: "Unknown",
};

/** The default: every state shown. */
export const allStates = (): ReadonlySet<DelegateState> => new Set(FILTER_STATES);

/** The rows whose state is shown. */
export function filterAgents<T extends { readonly view: AgentView }>(rows: readonly T[], shown: ReadonlySet<DelegateState>): T[] {
  return rows.filter((row) => shown.has(row.view.state));
}

/** How many of the rows are in each state. */
export function countStates(rows: readonly { readonly view: AgentView }[]): Record<DelegateState, number> {
  const counts = Object.fromEntries(FILTER_STATES.map((state) => [state, 0])) as Record<DelegateState, number>;
  for (const row of rows) {
    counts[row.view.state] += 1;
  }
  return counts;
}

/** How many states the filter hides: 0 is the default (no filter). */
export const hiddenCount = (shown: ReadonlySet<DelegateState>): number => FILTER_STATES.filter((state) => !shown.has(state)).length;

/** The set with one state turned on or off. */
export function toggleState(shown: ReadonlySet<DelegateState>, state: DelegateState, on: boolean): ReadonlySet<DelegateState> {
  const next = new Set(shown);
  if (on) {
    next.add(state);
  } else {
    next.delete(state);
  }
  return next;
}
