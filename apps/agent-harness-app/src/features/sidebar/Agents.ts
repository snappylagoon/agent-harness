import type { MethodResult } from "@agent-harness/client-sdk";
import { DelegateState as SubagentState, agentDisplayName, assertNever } from "@agent-harness/client-sdk";
import type { SessionActivity } from "@agent-harness/protocol";

import { AttentionState } from "../attention/Attention";

import { labelOf, markOf } from "../subagents/States";
import type { AgentView, Mark } from "../subagents/States";
import { modelOf } from "./Grouping";


export type SubagentItem = MethodResult<"sessions.subagents">["items"][number] & { readonly issue?: number | null };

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

export function rowView(item: SubagentItem): AgentRowView {
  const view: AgentView = { state: item.agentState, cause: item.agentStateCause };
  return {
    id: item.id,
    parentId: item.parentSessionId ?? null,
    name: item.labels.subagent_name ?? agentDisplayName(item.agentRef),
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

const ORDER: readonly SubagentState[] = [SubagentState.Blocked, SubagentState.Working, SubagentState.Done, SubagentState.Idle, SubagentState.Unknown];

export function sortAgents<T extends Pick<SubagentItem, "id" | "agentState" | "updatedAt">>(items: readonly T[]): T[] {
  return [...items].sort(
    (a, b) =>
      ORDER.indexOf(a.agentState) - ORDER.indexOf(b.agentState) ||
      (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

export const STRIP_CAP = 6;

/** The dot of a strip agent. Amber stays whatever runs; activity shows as a spinner, which hides the done-unseen dot. */
export function stripDot(view: AgentView, activity: SessionActivity | undefined): AttentionState | null {
  switch (view.state) {
    case SubagentState.Blocked:
      return AttentionState.NeedsYou;
    case SubagentState.Done:
      return activity === undefined ? AttentionState.DoneUnseen : null;
    case SubagentState.Working:
    case SubagentState.Idle:
    case SubagentState.Unknown:
      return null;
    default:
      return assertNever(view.state, "agent state");
  }
}

export function stripOf<T>(items: readonly T[], cap: number = STRIP_CAP): { readonly shown: readonly T[]; readonly more: number } {
  return { shown: items.slice(0, cap), more: Math.max(0, items.length - cap) };
}
