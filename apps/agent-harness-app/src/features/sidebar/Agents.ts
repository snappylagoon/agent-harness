import type { MethodResult } from "@agent-harness/client-sdk";
import { DelegateState, assertNever } from "@agent-harness/client-sdk";

import { AttentionState } from "../attention/Attention";

import { labelOf, markOf } from "../subagents/States";
import type { AgentView, Mark } from "../subagents/States";

// Shared delegate row data for the sidebar hierarchy, chat transcript and tab picker: what each shows and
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

/** How many sub-agent icons the collapsed strip shows before it says "+N". */
export const STRIP_CAP = 6;

/** The attention dot of a sub-agent in the collapsed strip, from its state: needs you, working, done and unseen; the rest has no dot (its words are in the label). */
export function stripDot(view: AgentView): AttentionState | null {
  switch (view.state) {
    case DelegateState.Blocked:
      return AttentionState.NeedsYou;
    case DelegateState.Working:
      return AttentionState.Working;
    case DelegateState.Done:
      return AttentionState.DoneUnseen;
    case DelegateState.Idle:
    case DelegateState.Unknown:
      return null;
    default:
      return assertNever(view.state, "agent state");
  }
}

/** The icons the strip shows and how many more there are. */
export function stripOf<T>(items: readonly T[], cap: number = STRIP_CAP): { readonly shown: readonly T[]; readonly more: number } {
  return { shown: items.slice(0, cap), more: Math.max(0, items.length - cap) };
}
