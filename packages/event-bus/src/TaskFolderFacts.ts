import { EventType } from "./Types";

export const TASK_FOLDER_FACT_PHASES = ["creating", "ready", "rolling_back", "removing", "missing"] as const;

export type TaskFolderFactData = {
  readonly project_id: string;
  readonly name: string;
  readonly repos: readonly string[];
  readonly branches: Readonly<Record<string, string | null>>;
  readonly phase: string;
};

export type TaskFolderRemovedData = { readonly project_id: string; readonly name: string; readonly phase?: string };

export type TaskFolderFact =
  | { readonly type: typeof EventType.TaskFolderCreated | typeof EventType.TaskFolderChanged; readonly data: TaskFolderFactData }
  | { readonly type: typeof EventType.TaskFolderRemoved; readonly data: TaskFolderRemovedData };

const id = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
const phaseOf = (value: unknown): value is string => typeof value === "string" && (TASK_FOLDER_FACT_PHASES as readonly string[]).includes(value);

export function parseTaskFolderFact(type: string, data: unknown): TaskFolderFact | null {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return null;
  const record = data as Record<string, unknown>;
  if (!id(record.project_id) || !id(record.name)) return null;
  switch (type) {
    case EventType.TaskFolderRemoved:
      if (record.phase === undefined) return { type, data: { project_id: record.project_id, name: record.name } };
      return phaseOf(record.phase) ? { type, data: { project_id: record.project_id, name: record.name, phase: record.phase } } : null;
    case EventType.TaskFolderCreated:
    case EventType.TaskFolderChanged: {
      if (!Array.isArray(record.repos) || !record.repos.every(id) || !phaseOf(record.phase)) return null;
      const branches = record.branches;
      if (typeof branches !== "object" || branches === null || Array.isArray(branches)) return null;
      const map: Record<string, string | null> = {};
      for (const [repo, branch] of Object.entries(branches)) {
        if (branch !== null && !id(branch)) return null;
        map[repo] = branch;
      }
      return { type, data: { project_id: record.project_id, name: record.name, repos: [...record.repos] as string[], branches: map, phase: record.phase } };
    }
    default:
      return null;
  }
}
