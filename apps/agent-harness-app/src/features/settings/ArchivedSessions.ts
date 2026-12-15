import { assertNever } from "@agent-harness/client-sdk";

import { MODEL_LABEL } from "../chat/Settings";
import { matchesSearch } from "./Collection";

// Settings > Sessions > Archived, as plain data: the rows (every archived session: a chat, a project session or a sub-agent under its lead), the search
// and filters, and the selection and bulk flow as one reducer. The component only draws it and runs the calls.
//
//   phase       what it is                                    events that leave it
//   idle        nothing selected                              toggle, select_many, range -> selecting; request_delete -> confirming; request_restore -> restoring
//   selecting   one or more rows ticked                       toggle (the last off -> idle), select_many, range, clear, request_* as above
//   confirming  the dialog that states the count is open      cancel -> where it came from; confirm -> deleting
//   deleting    sessions.delete runs one by one               result (the last one ends it), stop
//   restoring   sessions.update (active) runs one by one      result (the last one ends it), stop
//   done_with_errors  some calls failed, the rest went through  dismiss -> selecting (the failed ones ticked)
//
// A run that ends with no failure goes to idle (a toast says how many); a stopped run leaves what it did not reach (and what failed) ticked.
// An event that does not fit the phase (a result after a stop, a toggle while confirming) leaves the state as it is.

export const ArchivedKind = { Chat: "chat", ProjectSession: "project_session", SubAgent: "sub_agent" } as const;
export type ArchivedKind = (typeof ArchivedKind)[keyof typeof ArchivedKind];

export const KIND_LABEL: Readonly<Record<ArchivedKind, string>> = { [ArchivedKind.Chat]: "Chat", [ArchivedKind.ProjectSession]: "Project session", [ArchivedKind.SubAgent]: "Sub-agent" };

/** What `sessions.list` gives of a session, as far as this page reads it. */
export type ArchivedSession = {
  readonly id: string;
  readonly title: string | null;
  readonly agentRef: string;
  readonly updatedAt: string;
  readonly labels: Readonly<Record<string, string>>;
  readonly parentSessionId: string | null;
};

export type ArchivedRow = {
  readonly id: string;
  readonly title: string;
  readonly kind: ArchivedKind;
  readonly projectId: string | null;
  readonly projectName: string | null;
  readonly model: string | null;
  readonly agentRef: string;
  /** Closing a session is a change of it, so its last update is when it was archived. */
  readonly archivedAt: string;
  readonly parentSessionId: string | null;
};

export const kindOf = (session: Pick<ArchivedSession, "parentSessionId">, projectId: string | null): ArchivedKind =>
  session.parentSessionId !== null ? ArchivedKind.SubAgent : projectId !== null ? ArchivedKind.ProjectSession : ArchivedKind.Chat;

/** The rows, newest archived first. `projectOf` says which project a session is bound to (and its name). */
export function archivedRows(sessions: readonly ArchivedSession[], projectOf: ReadonlyMap<string, { readonly id: string; readonly name: string }>): ArchivedRow[] {
  return sessions
    .map((session): ArchivedRow => {
      const project = projectOf.get(session.id) ?? null;
      return {
        id: session.id,
        title: session.title ?? "Untitled session",
        kind: kindOf(session, project?.id ?? null),
        projectId: project?.id ?? null,
        projectName: project?.name ?? null,
        model: session.labels[MODEL_LABEL] ?? null,
        agentRef: session.agentRef,
        archivedAt: session.updatedAt,
        parentSessionId: session.parentSessionId,
      };
    })
    .sort((a, b) => Date.parse(b.archivedAt) - Date.parse(a.archivedAt) || a.id.localeCompare(b.id));
}

export const ALL = "all";
export const NO_PROJECT = "none";

export type ArchivedFilters = { readonly search: string; readonly kind: ArchivedKind | typeof ALL; readonly project: string };
export const NO_FILTERS: ArchivedFilters = { search: "", kind: ALL, project: ALL };

/** The rows that fit the search (title, project, model, agent, id) and the filters. */
export function filterArchived(rows: readonly ArchivedRow[], filters: ArchivedFilters): ArchivedRow[] {
  return rows.filter(
    (row) =>
      (filters.kind === ALL || row.kind === filters.kind) &&
      (filters.project === ALL || (filters.project === NO_PROJECT ? row.projectId === null : row.projectId === filters.project)) &&
      matchesSearch(filters.search, row.title, row.projectName ?? "", row.model ?? "", row.agentRef, row.id),
  );
}

/** The projects the rows belong to, by name, for the project filter. */
export function projectsOf(rows: readonly ArchivedRow[]): { readonly id: string; readonly name: string }[] {
  const found = new Map<string, string>();
  for (const row of rows) {
    if (row.projectId !== null) {
      found.set(row.projectId, row.projectName ?? row.projectId);
    }
  }
  return [...found].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
}

/** A delete order in which a sub-agent goes before its lead: deleting a lead removes its sub-agents too, and a call for one that is gone would fail. */
export function deleteOrder(rows: readonly ArchivedRow[], ids: readonly string[]): string[] {
  const chosen = new Set(ids);
  const byId = new Map(rows.map((row) => [row.id, row]));
  const depth = (id: string): number => {
    let steps = 0;
    for (let at = byId.get(id)?.parentSessionId; at !== null && at !== undefined && steps < 32; at = byId.get(at)?.parentSessionId) {
      steps += 1;
    }
    return steps;
  };
  return ids.filter((id) => chosen.has(id)).sort((a, b) => depth(b) - depth(a));
}

// ---- the selection and bulk flow ----

export const FlowPhase = { Idle: "idle", Selecting: "selecting", Confirming: "confirming", Deleting: "deleting", Restoring: "restoring", DoneWithErrors: "done_with_errors" } as const;
export type FlowPhase = (typeof FlowPhase)[keyof typeof FlowPhase];

export const FlowAction = { Delete: "delete", Restore: "restore" } as const;
export type FlowAction = (typeof FlowAction)[keyof typeof FlowAction];

export type Failure = { readonly id: string; readonly message: string };

export type Flow =
  | { readonly phase: typeof FlowPhase.Idle }
  | { readonly phase: typeof FlowPhase.Selecting; readonly selected: readonly string[]; readonly anchor: string | null }
  /** `ids` are what will be deleted (`all`: the Delete all archived action); `selection` is what was ticked before (kept for Cancel). */
  | { readonly phase: typeof FlowPhase.Confirming; readonly ids: readonly string[]; readonly all: boolean; readonly selection: readonly string[] }
  | { readonly phase: typeof FlowPhase.Deleting | typeof FlowPhase.Restoring; readonly total: number; readonly remaining: readonly string[]; readonly succeeded: number; readonly failures: readonly Failure[] }
  | { readonly phase: typeof FlowPhase.DoneWithErrors; readonly action: FlowAction; readonly total: number; readonly succeeded: number; readonly failures: readonly Failure[] };

export const IDLE: Flow = { phase: FlowPhase.Idle };

export const FlowEventType = {
  Toggle: "toggle",
  SelectMany: "select_many",
  Range: "range",
  Clear: "clear",
  RequestDelete: "request_delete",
  RequestRestore: "request_restore",
  Cancel: "cancel",
  Confirm: "confirm",
  Result: "result",
  Stop: "stop",
  Dismiss: "dismiss",
} as const;

export type FlowEvent =
  | { readonly type: typeof FlowEventType.Toggle; readonly id: string }
  | { readonly type: typeof FlowEventType.SelectMany; readonly ids: readonly string[] }
  /** Shift-click: tick every row between the last ticked one and `id`, in the order shown (`order`). */
  | { readonly type: typeof FlowEventType.Range; readonly id: string; readonly order: readonly string[] }
  | { readonly type: typeof FlowEventType.Clear }
  | { readonly type: typeof FlowEventType.RequestDelete; readonly ids: readonly string[]; readonly all?: boolean }
  | { readonly type: typeof FlowEventType.RequestRestore; readonly ids: readonly string[] }
  | { readonly type: typeof FlowEventType.Cancel }
  | { readonly type: typeof FlowEventType.Confirm }
  | { readonly type: typeof FlowEventType.Result; readonly id: string; readonly error: string | null }
  | { readonly type: typeof FlowEventType.Stop }
  | { readonly type: typeof FlowEventType.Dismiss };

const selectingOf = (selected: readonly string[], anchor: string | null = null): Flow => (selected.length === 0 ? IDLE : { phase: FlowPhase.Selecting, selected, anchor });
const ticked = (flow: Flow): readonly string[] => (flow.phase === FlowPhase.Selecting ? flow.selected : []);
const running = (action: FlowAction, ids: readonly string[]): Flow => ({ phase: action === FlowAction.Delete ? FlowPhase.Deleting : FlowPhase.Restoring, total: ids.length, remaining: ids, succeeded: 0, failures: [] });

/** What a run that has no row left to do, or was stopped, becomes. */
function finished(flow: Extract<Flow, { phase: typeof FlowPhase.Deleting | typeof FlowPhase.Restoring }>, stopped: boolean): Flow {
  if (!stopped && flow.failures.length === 0) {
    return IDLE;
  }
  if (stopped) {
    return selectingOf([...flow.remaining, ...flow.failures.map((failure) => failure.id)]);
  }
  return { phase: FlowPhase.DoneWithErrors, action: flow.phase === FlowPhase.Deleting ? FlowAction.Delete : FlowAction.Restore, total: flow.total, succeeded: flow.succeeded, failures: flow.failures };
}

export function reduceFlow(flow: Flow, event: FlowEvent): Flow {
  switch (event.type) {
    case FlowEventType.Toggle: {
      if (flow.phase !== FlowPhase.Idle && flow.phase !== FlowPhase.Selecting) {
        return flow;
      }
      const now = ticked(flow);
      return now.includes(event.id) ? selectingOf(now.filter((id) => id !== event.id), event.id) : selectingOf([...now, event.id], event.id);
    }
    case FlowEventType.SelectMany:
      return flow.phase === FlowPhase.Idle || flow.phase === FlowPhase.Selecting ? selectingOf([...new Set([...ticked(flow), ...event.ids])], event.ids[0] ?? null) : flow;
    case FlowEventType.Range: {
      if (flow.phase !== FlowPhase.Idle && flow.phase !== FlowPhase.Selecting) {
        return flow;
      }
      const from = flow.phase === FlowPhase.Selecting && flow.anchor !== null ? event.order.indexOf(flow.anchor) : -1;
      const to = event.order.indexOf(event.id);
      if (from === -1 || to === -1) {
        return reduceFlow(flow, { type: FlowEventType.Toggle, id: event.id });
      }
      const between = event.order.slice(Math.min(from, to), Math.max(from, to) + 1);
      return selectingOf([...new Set([...ticked(flow), ...between])], event.id);
    }
    case FlowEventType.Clear:
      return flow.phase === FlowPhase.Selecting ? IDLE : flow;
    case FlowEventType.RequestDelete:
      return (flow.phase === FlowPhase.Idle || flow.phase === FlowPhase.Selecting) && event.ids.length > 0 ? { phase: FlowPhase.Confirming, ids: event.ids, all: event.all === true, selection: ticked(flow) } : flow;
    case FlowEventType.RequestRestore:
      return (flow.phase === FlowPhase.Idle || flow.phase === FlowPhase.Selecting) && event.ids.length > 0 ? running(FlowAction.Restore, event.ids) : flow;
    case FlowEventType.Cancel:
      return flow.phase === FlowPhase.Confirming ? selectingOf(flow.selection) : flow;
    case FlowEventType.Confirm:
      return flow.phase === FlowPhase.Confirming ? running(FlowAction.Delete, flow.ids) : flow;
    case FlowEventType.Result: {
      if (flow.phase !== FlowPhase.Deleting && flow.phase !== FlowPhase.Restoring) {
        return flow;
      }
      if (!flow.remaining.includes(event.id)) {
        return flow;
      }
      const next = {
        ...flow,
        remaining: flow.remaining.filter((id) => id !== event.id),
        succeeded: flow.succeeded + (event.error === null ? 1 : 0),
        failures: event.error === null ? flow.failures : [...flow.failures, { id: event.id, message: event.error }],
      };
      return next.remaining.length === 0 ? finished(next, false) : next;
    }
    case FlowEventType.Stop:
      return flow.phase === FlowPhase.Deleting || flow.phase === FlowPhase.Restoring ? finished(flow, true) : flow;
    case FlowEventType.Dismiss:
      return flow.phase === FlowPhase.DoneWithErrors ? selectingOf(flow.failures.map((failure) => failure.id)) : flow;
    default:
      return assertNever(event, "archived flow event");
  }
}

/** The ids ticked now (only while selecting). */
export const selectedOf = (flow: Flow): readonly string[] => ticked(flow);

/** Whether the rows can be ticked or acted on: not while a dialog is open or a run goes on. */
export const interactive = (flow: Flow): boolean => flow.phase === FlowPhase.Idle || flow.phase === FlowPhase.Selecting || flow.phase === FlowPhase.DoneWithErrors;

/** The title and text of the confirmation: it says how many, and that it cannot be undone. */
export function confirmText(ids: readonly string[], titleOfOne: string | null, all: boolean): { readonly title: string; readonly body: string; readonly confirm: string } {
  const withSubAgents = "Their sub-agent sessions, turns, facts and files go with them. This cannot be undone.";
  if (all) {
    return { title: `Delete all ${ids.length} archived sessions?`, body: `Every archived session is removed for good. ${withSubAgents}`, confirm: `Delete ${ids.length}` };
  }
  if (ids.length === 1) {
    return { title: "Delete this archived session?", body: `"${titleOfOne ?? "Untitled session"}" and its turns are removed. This cannot be undone.`, confirm: "Delete" };
  }
  return { title: `Delete ${ids.length} archived sessions?`, body: `The ${ids.length} chosen sessions are removed for good. ${withSubAgents}`, confirm: `Delete ${ids.length}` };
}
