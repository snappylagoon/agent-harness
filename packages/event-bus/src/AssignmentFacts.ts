import { EventType } from "./Types";

export type AssignmentEventType = typeof EventType.AssignmentStarted | typeof EventType.AssignmentFinished;

/** Existing job payload: session_id is the subagent; status remains the job's execution state. */
export type AssignmentEventData = {
  readonly session_id: string;
  readonly parent_session_id: string;
  readonly job_id: string;
  readonly status: string;
};

export type AssignmentFact = { readonly type: AssignmentEventType; readonly data: AssignmentEventData };

/** Canonicalize a fact's name without republishing it or changing its envelope identity. */
export function assignmentEventTypeOf(type: string): AssignmentEventType | null {
  switch (type) {
    case EventType.AssignmentStarted:
    case EventType.DelegateStarted:
      return EventType.AssignmentStarted;
    case EventType.AssignmentFinished:
    case EventType.DelegateFinished:
      return EventType.AssignmentFinished;
    default:
      return null;
  }
}

/** Both spellings refer to one event, including when a filter contains both. */
export function assignmentEventNames(type: string): readonly [string, AssignmentEventType] | null {
  const current = assignmentEventTypeOf(type);
  if (current === null) return null;
  return [current === EventType.AssignmentStarted ? EventType.DelegateStarted : EventType.DelegateFinished, current];
}

const id = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;

/** Accept current and historical events; transport and replay keep their original names and ids. */
export function parseAssignmentFact(type: string, data: unknown): AssignmentFact | null {
  const canonicalType = assignmentEventTypeOf(type);
  if (canonicalType === null || typeof data !== "object" || data === null || Array.isArray(data)) return null;
  const record = data as Record<string, unknown>;
  if (!id(record.session_id) || !id(record.parent_session_id) || !id(record.job_id) || !id(record.status)) return null;
  return {
    type: canonicalType,
    data: { session_id: record.session_id, parent_session_id: record.parent_session_id, job_id: record.job_id, status: record.status },
  };
}
