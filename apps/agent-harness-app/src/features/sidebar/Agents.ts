import type { MethodResult } from "@agent-harness/client-sdk";
import { DelegateState, DelegateStateCause, agentDisplayName, assertNever } from "@agent-harness/client-sdk";

import { AttentionState } from "../attention/Attention";

import { labelOf, markOf } from "../subagents/States";
import type { AgentView, Mark } from "../subagents/States";
import { modelOf } from "./Grouping";


export type DelegateItem = MethodResult<"sessions.delegates">["items"][number] & { readonly issue?: number | null };

export type AgentRowView = {
  readonly id: string;
  readonly parentId: string | null;
  readonly name: string;
  readonly model: string | null;
  readonly updatedAt: string;
  readonly task: string;
  readonly chat: string;
  readonly issue: number | null;
  readonly view: AgentView;
  readonly label: string;
  readonly mark: Mark;
};

export const TASK_CHARS = 80;

export function taskLine(task: string): string {
  const first = task.split("\n").find((line) => line.trim() !== "")?.trim() ?? "";
  return first.length > TASK_CHARS ? `${first.slice(0, TASK_CHARS - 1)}…` : first;
}

export function rowView(item: DelegateItem): AgentRowView {
  const view: AgentView = { state: item.agentState, cause: item.agentStateCause };
  return {
    id: item.id,
    parentId: item.parentSessionId ?? null,
    name: agentDisplayName(item.agentRef),
    model: item.model ?? modelOf(item),
    updatedAt: item.updatedAt,
    task: taskLine(item.task),
    chat: item.parentTitle ?? "Untitled chat",
    issue: item.issue ?? null,
    view,
    label: labelOf(view),
    mark: markOf(view),
  };
}

const ORDER: readonly DelegateState[] = [DelegateState.Blocked, DelegateState.Working, DelegateState.Done, DelegateState.Idle, DelegateState.Unknown];

export function sortAgents<T extends Pick<DelegateItem, "id" | "agentState" | "updatedAt">>(items: readonly T[]): T[] {
  return [...items].sort(
    (a, b) =>
      ORDER.indexOf(a.agentState) - ORDER.indexOf(b.agentState) ||
      (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

export const STRIP_CAP = 6;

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

export function isWorkingView(view: AgentView): boolean {
  return view.state === DelegateState.Working || (view.state === DelegateState.Unknown && view.cause === DelegateStateCause.NoTurn);
}

export function workingSessionsOf(items: readonly Pick<DelegateItem, "id" | "parentSessionId" | "agentState" | "agentStateCause">[]): ReadonlySet<string> {
  const sessions = new Set<string>();
  for (const item of items) {
    if (!isWorkingView({ state: item.agentState, cause: item.agentStateCause })) {
      continue;
    }
    sessions.add(item.id);
    if (item.parentSessionId !== null && item.parentSessionId !== undefined) {
      sessions.add(item.parentSessionId);
    }
  }
  return sessions;
}

export function stripOf<T>(items: readonly T[], cap: number = STRIP_CAP): { readonly shown: readonly T[]; readonly more: number } {
  return { shown: items.slice(0, cap), more: Math.max(0, items.length - cap) };
}
