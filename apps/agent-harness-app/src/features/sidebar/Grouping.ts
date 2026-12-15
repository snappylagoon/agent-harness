import { MODEL_LABEL } from "../chat/Settings";
import { isArchived } from "../sessions/Edit";

// What the sidebar's session list shows, as plain data: the filter, the order and the two views (live, archived). The component only draws it.

export type SessionRow = { readonly id: string; readonly title: string | null; readonly agentRef: string; readonly state: string; readonly updatedAt: string; readonly labels: Readonly<Record<string, string>>; readonly ownerId?: string | null };

/** The list in the order it is drawn: `attention` (a pending approval) first, then `rest`. There is no header between them. */
export type SessionGroups<T extends SessionRow> = { readonly attention: T[]; readonly rest: T[] };

export const sessionTitle = (row: SessionRow): string => row.title ?? "Untitled session";

/** The longest owner label a row shows. */
const OWNER_LABEL_MAX = 12;

/** Who owns a row that is not the current person's (a project member's session, with `access.project_roles`): a short id; null for your own or when unknown. */
export function ownerLabel(row: SessionRow, me: string | null): string | null {
  const owner = row.ownerId ?? null;
  return owner === null || me === null || owner === me ? null : owner.slice(0, OWNER_LABEL_MAX);
}

export const modelOf = (row: SessionRow): string | null => row.labels[MODEL_LABEL] ?? null;

/** Does the row fit what was typed? Every word must appear in the title, the agent, the model or the id (case does not matter). */
export function matchesQuery(row: SessionRow, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter((word) => word !== "");
  const haystack = `${sessionTitle(row)} ${row.agentRef} ${modelOf(row) ?? ""} ${row.id}`.toLowerCase();
  return words.every((word) => haystack.includes(word));
}

/**
 * The rows that fit `query`, most recent first, for one view: the live sessions (any state but archived), the ones that need attention (a
 * pending approval) first, or the archived ones (none needs attention). Whether a turn is running is not in the sessions list.
 */
export function groupSessions<T extends SessionRow>(rows: readonly T[], needsApproval: ReadonlySet<string>, query: string, view: "live" | "archived" = "live"): SessionGroups<T> {
  const sorted = rows.filter((row) => isArchived(row) === (view === "archived") && matchesQuery(row, query)).sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  if (view === "archived") {
    return { attention: [], rest: sorted };
  }
  return { attention: sorted.filter((row) => needsApproval.has(row.id)), rest: sorted.filter((row) => !needsApproval.has(row.id)) };
}
