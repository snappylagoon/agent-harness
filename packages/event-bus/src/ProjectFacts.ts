import { EventType } from "./Types";

/** Committed project writes carry identity only, never paths, settings or credentials. */
export type ProjectFactData = { readonly project_id: string };

/** A binding's resulting state; null project/workspace means unbound. */
export type SessionProjectChangedData = {
  readonly session_id: string;
  readonly project_id: string | null;
  readonly previous_project_id: string | null;
  readonly workspace: string | null;
};

/** A chat's folder list or flag changed; ids only, never paths. */
export type SessionFoldersChangedData = { readonly session_id: string };

export type ProjectFact =
  | { readonly type: typeof EventType.ProjectCreated | typeof EventType.ProjectUpdated | typeof EventType.ProjectDeleted; readonly data: ProjectFactData }
  | { readonly type: typeof EventType.SessionProjectChanged; readonly data: SessionProjectChangedData };

const id = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
const nullableId = (value: unknown): value is string | null => value === null || id(value);

/** Narrow unknown event data at a consumer boundary; historical facts are not current navigation intent. */
export function parseProjectFact(type: string, data: unknown): ProjectFact | null {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return null;
  const record = data as Record<string, unknown>;
  switch (type) {
    case EventType.ProjectCreated:
    case EventType.ProjectUpdated:
    case EventType.ProjectDeleted:
      return id(record.project_id) ? { type, data: { project_id: record.project_id } } : null;
    case EventType.SessionProjectChanged:
      if (!id(record.session_id) || !nullableId(record.project_id) || !nullableId(record.previous_project_id) || !nullableId(record.workspace)) return null;
      if (record.project_id === null && (record.previous_project_id === null || record.workspace !== null)) return null;
      return { type, data: { session_id: record.session_id, project_id: record.project_id, previous_project_id: record.previous_project_id, workspace: record.workspace } };
    default:
      return null;
  }
}
