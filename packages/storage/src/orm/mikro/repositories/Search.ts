/**
 * `MikroSessionSearchRepository`: `ISessionSearchRepository` over MikroORM.
 *
 * Every scan joins the owning session and puts the caller's `Visibility` in the `WHERE` (`visibilityClause`: tenant, owner ids,
 * labels), with the tenant as a column of the row itself too: what the caller may not view is never read, and no page is
 * filtered after reading. The filters (type, labels, time, timeline, edge) are in the same statement. An edge's message is
 * then read as a document, by the ids the statement returned, so its text is found in process and never stored twice.
 */

import type { AiMessage } from "@agent-harness/core";
import type { SessionMessage, TurnEdgeKind } from "@agent-harness/sessions";
import type {
  HistoryCandidates,
  HistoryEdgeRow,
  HistoryFileUnitRow,
  HistoryScan,
  HistorySummaryRow,
  ISessionSearchRepository,
} from "@agent-harness/sessions/repositories/Search";
import { SessionMessageEntity } from "../Entities";
import type { MikroUnit } from "../Unit";
import { allOf, inList, jsonKey, select, visibilityClause } from "./Support";
import type { Sql } from "./Support";

/** The most ids in one `IN` list. */
const CHUNK = 400;

/**
 * The filters of a scan that are about the session and the time, as SQL over the alias `s` (session) and the column that says when
 * (`t.started_at` for a turn; a file's `f.created_at`).
 */
function filtersOf(unit: MikroUnit, scan: HistoryCandidates, when: string = "t.started_at"): Sql[] {
  const parts: Sql[] = [];
  if (scan.sessionTypes !== null) {
    parts.push(inList("s.session_type", scan.sessionTypes));
  }
  for (const [key, values] of Object.entries(scan.labels ?? {})) {
    parts.push(inList(jsonKey(unit.dialect, "s.labels", key), values));
  }
  if (scan.since !== null) {
    parts.push({ text: `${when} >= ?`, params: [scan.since.getTime()] });
  }
  if (scan.until !== null) {
    parts.push({ text: `${when} < ?`, params: [scan.until.getTime()] });
  }
  if (scan.excludeSessionIds != null && scan.excludeSessionIds.length > 0) {
    parts.push({ text: `s.id not in (${scan.excludeSessionIds.map(() => "?").join(", ")})`, params: scan.excludeSessionIds });
  }
  return parts;
}

/** The turn is on the session's active timeline (alias `t` the turn, `s` the session). */
export const ON_ACTIVE_TIMELINE: Sql = {
  text: "exists (select 1 from session_timeline_turns m where m.turn_id = t.id and m.timeline_id = s.active_timeline_id)",
  params: [],
};

/** The filters of a scan over the turn edges (aliases `e` the edge, `t` the turn, `s` the session), beyond tenant and visibility. */
export function edgeFilters(unit: MikroUnit, scan: HistoryCandidates): Sql[] {
  return [
    ...(scan.edge === null ? [] : [{ text: "e.edge = ?", params: [scan.edge] }]),
    ...(scan.timeline === "active" ? [ON_ACTIVE_TIMELINE] : []),
    ...filtersOf(unit, scan),
  ];
}

/** The filters of a scan over the turn summaries (aliases `u` the summary, `t` the turn, `s` the session). */
export function summaryFilters(unit: MikroUnit, scan: HistoryCandidates): Sql[] {
  return [...(scan.timeline === "active" ? [{ text: "u.timeline_id = s.active_timeline_id", params: [] }] : []), ...filtersOf(unit, scan)];
}

/** The filters of a scan over file units (aliases `u` the unit, `f` its file, `s` the session), beyond tenant and visibility: the turn filters (edge, timeline) do not apply, the time is when the file was attached. */
export function fileUnitFilters(unit: MikroUnit, scan: HistoryCandidates): Sql[] {
  return filtersOf(unit, scan, "f.created_at");
}

type EdgeSqlRow = {
  session_id: string;
  turn_id: string;
  turn_position: number | string;
  edge: string;
  role: string;
  message_id: string;
  turn_at: number | string | null;
};

type SummarySqlRow = {
  id: string;
  session_id: string;
  turn_id: string;
  timeline_id: string;
  turn_position: number | string;
  content: string;
  turn_at: number | string | null;
};

type FileUnitSqlRow = {
  id: string;
  session_id: string;
  file_id: string;
  file_name: string;
  unit_index: number | string;
  kind: string;
  label: string;
  text: string;
  file_at: number | string | null;
};

const dateOf = (value: number | string | null): Date | null => (value === null ? null : new Date(Number(value)));

export class MikroSessionSearchRepository implements ISessionSearchRepository {
  constructor(private readonly unit: MikroUnit) {}

  async edges(tenant: string, scan: HistoryScan): Promise<readonly HistoryEdgeRow[]> {
    const where = allOf([
      { text: "e.tenant = ?", params: [tenant] },
      visibilityClause(this.unit.dialect, scan.visible, "s"),
      ...edgeFilters(this.unit, scan),
    ]);
    const rows = await select<EdgeSqlRow>(
      this.unit,
      `select e.session_id, e.turn_id, t.depth as turn_position, e.edge, e.role, e.message_id, t.started_at as turn_at
         from session_turn_edges e
         join sessions s on s.id = e.session_id
         join session_turns t on t.id = e.turn_id
        where ${where.text}
        order by coalesce(t.started_at, 0) desc, t.id desc, e.edge asc
        limit ?`,
      [...where.params, scan.limit],
    );
    const documents = await this.documents(rows.map((row) => ({ turnId: row.turn_id, messageId: row.message_id })));
    return rows.map((row) => ({
      sessionId: row.session_id,
      turnId: row.turn_id,
      position: Number(row.turn_position),
      edge: row.edge as TurnEdgeKind,
      role: row.role,
      messageId: row.message_id,
      message: documents.get(`${row.turn_id}\u0000${row.message_id}`) ?? null,
      at: dateOf(row.turn_at),
    }));
  }

  async summaries(tenant: string, scan: HistoryScan): Promise<readonly HistorySummaryRow[]> {
    const where = allOf([
      { text: "u.tenant = ?", params: [tenant] },
      visibilityClause(this.unit.dialect, scan.visible, "s"),
      ...summaryFilters(this.unit, scan),
    ]);
    const rows = await select<SummarySqlRow>(
      this.unit,
      `select u.id, u.session_id, u.turn_id, u.timeline_id, t.depth as turn_position, u.content, t.started_at as turn_at
         from session_turn_summaries u
         join sessions s on s.id = u.session_id
         join session_turns t on t.id = u.turn_id
        where ${where.text}
        order by coalesce(t.started_at, 0) desc, t.id desc, u.id asc
        limit ?`,
      [...where.params, scan.limit],
    );
    return rows.map((row) => ({
      sessionId: row.session_id,
      turnId: row.turn_id,
      position: Number(row.turn_position),
      summaryId: row.id,
      timelineId: row.timeline_id,
      content: row.content,
      at: dateOf(row.turn_at),
    }));
  }

  async fileUnits(tenant: string, scan: HistoryScan): Promise<readonly HistoryFileUnitRow[]> {
    const where = allOf([
      { text: "u.tenant = ?", params: [tenant] },
      visibilityClause(this.unit.dialect, scan.visible, "s"),
      ...fileUnitFilters(this.unit, scan),
    ]);
    const rows = await select<FileUnitSqlRow>(
      this.unit,
      `select u.id, u.session_id, u.file_id, f.name as file_name, u.unit_index, u.kind, u.label, u.text, f.created_at as file_at
         from session_file_units u
         join session_files f on f.id = u.file_id and f.deleted_at is null
         join sessions s on s.id = u.session_id
        where ${where.text}
        order by coalesce(f.created_at, 0) desc, f.id desc, u.unit_index asc
        limit ?`,
      [...where.params, scan.limit],
    );
    return rows.map((row) => ({
      sessionId: row.session_id,
      fileId: row.file_id,
      fileName: row.file_name,
      unitId: row.id,
      unitIndex: Number(row.unit_index),
      kind: row.kind,
      label: row.label,
      text: row.text,
      at: dateOf(row.file_at),
    }));
  }

  /**
   * The message documents these (turn, id) pairs name, by `turn_id` and id. A message id is only unique within its turn, so the
   * read is by turn as well: by id alone it would read every turn's message of that id, of every tenant, to throw most away.
   */
  private async documents(pairs: readonly { readonly turnId: string; readonly messageId: string }[]): Promise<Map<string, AiMessage>> {
    const found = new Map<string, AiMessage>();
    const wanted = new Set(pairs.map((pair) => `${pair.turnId}\u0000${pair.messageId}`));
    const turns = [...new Set(pairs.map((pair) => pair.turnId))];
    for (let start = 0; start < turns.length; start += CHUNK) {
      const ofTurns = new Set(turns.slice(start, start + CHUNK));
      const ids = [...new Set(pairs.filter((pair) => ofTurns.has(pair.turnId)).map((pair) => pair.messageId))];
      const messages = await this.unit.rows<SessionMessage>(SessionMessageEntity, { turnId: { $in: [...ofTurns] }, id: { $in: ids } });
      for (const message of messages) {
        const key = `${message.turnId}\u0000${message.id}`;
        if (wanted.has(key)) {
          found.set(key, message.message);
        }
      }
    }
    return found;
  }
}
