/**
 * `MikroSessionRepository`: `ISessionRepository` over MikroORM (every method),.
 *
 * Writes are `em.insert` / `em.nativeUpdate`; a query that is easier in SQL (a JSON label, a tuple cursor, `NOT EXISTS`)
 * selects ids (`Support.ts`) and the sessions are read back through the entity, so the column types do their work.
 *
 * `delete` owns the cascade: sessions, timelines and turns point at one another, so it lets go of the cycle first and then
 * deletes in order; a fork keeps its copy and loses only the pointer back. The tables of the other repositories are deleted by
 * name (they are not this repository's entities).
 */

import { type Session, type SessionMoveKind, sessionSources, sessionTarget } from "@agent-harness/sessions";
import type { ISessionRepository, SessionListQuery } from "@agent-harness/sessions/repositories/Sessions";
import { EventType } from "@agent-harness/event-bus";
import { SessionEntity, SessionJobEntity, SessionTimelineEntity, SessionTimelineTurnEntity, SessionTurnEntity } from "../Entities";
import type { MikroUnit } from "../Unit";
import { dropSessionOwners } from "./Embeddings";
import { emitEvent } from "./Emit";
import { OPEN_TURN_STATES, allOf, byIds, effectiveAgent, inList, jsonKey, run, savepoint, select, visibilityClause, without } from "./Support";

export { OPEN_TURN_STATES };

const KIND = "session";

/** The data of a session event: ids and the title only. */
function sessionData(sessionId: string, title: string | null | undefined): Record<string, unknown> {
  return { session_id: sessionId, ...(title == null ? {} : { title }) };
}

export class MikroSessionRepository implements ISessionRepository {
  constructor(private readonly unit: MikroUnit) {}

  private seen(session: Session): Session {
    return this.unit.remember(KIND, session.id, session);
  }

  /** `lock` is `FOR UPDATE` over PostgreSQL; SQLite has one writer, so every unit is already single flight per session. */
  async get(sessionId: string, options: { readonly lock?: boolean } = {}): Promise<Session | null> {
    const found = await this.unit.one<Session>(SessionEntity, { id: sessionId }, options.lock === true ? "update" : undefined);
    return found === null ? null : this.seen(found);
  }

  /** `FOR KEY SHARE SKIP LOCKED` over PostgreSQL, in id order: the given sessions that exist and that no other unit holds for update. SQLite: the ones that exist (one writer). */
  async holdKeys(sessionIds: readonly string[]): Promise<ReadonlySet<string>> {
    if (sessionIds.length === 0) {
      return new Set();
    }
    const ids = [...new Set(sessionIds)].sort();
    const found = await select<{ id: string }>(
      this.unit,
      `select id from sessions where ${inList("id", ids).text} order by id asc${this.unit.lockClause("key-share")}`,
      ids,
    );
    return new Set(found.map((row) => row.id));
  }

  async list(query: SessionListQuery): Promise<readonly Session[]> {
    const where = allOf([
      query.ownerId == null ? undefined : { text: "owner_id = ?", params: [query.ownerId] },
      visibilityClause(this.unit.dialect, query.visible), // the policy's decision, made by the query and not after it
      query.createdFrom == null ? undefined : { text: "created_at >= ?", params: [query.createdFrom.getTime()] },
      query.createdTo == null ? undefined : { text: "created_at < ?", params: [query.createdTo.getTime()] },
      query.agentRef == null ? undefined : { text: `${effectiveAgent("sessions")} = ?`, params: [query.agentRef] },
      query.sessionType == null ? undefined : { text: "session_type = ?", params: [query.sessionType] },
      query.state == null ? undefined : { text: "state = ?", params: [query.state] },
      query.trigger == null ? undefined : { text: "trigger = ?", params: [query.trigger] },
      query.source == null ? undefined : { text: "source = ?", params: [query.source] },
      query.parentSessionId == null ? undefined : { text: "parent_session_id = ?", params: [query.parentSessionId] },
      query.topLevel === true ? { text: "parent_session_id is null", params: [] } : undefined,
      query.projectId == null ? undefined : { text: "id in (select session_id from session_projects where project_id = ?)", params: [query.projectId] },
      query.noProject === true ? { text: "id not in (select session_id from session_projects)", params: [] } : undefined,
      ...Object.entries(query.labels ?? {}).map(([key, value]) => ({ text: `${jsonKey(this.unit.dialect, "sessions.labels", key)} = ?`, params: [value] })),
      query.before == null ? undefined : { text: "(updated_at, id) < (?, ?)", params: [query.before[0].getTime(), query.before[1]] },
    ]);
    const rows = await select<{ id: string }>(
      this.unit,
      `select id from sessions where ${where.text} order by updated_at desc, id desc limit ?`,
      [...where.params, query.limit],
    );
    return (await byIds<Session>(this.unit, SessionEntity, rows.map((row) => row.id))).map((session) => this.seen(session));
  }

  async byKey(
    trigger: string,
    source: string | null,
    key: string,
    options: { readonly tenant?: string } = {},
  ): Promise<Session | null> {
    const found = await this.unit.rows<Session>(SessionEntity, { tenant: options.tenant ?? "default", trigger, idempotencyKey: key });
    // a null source counts as one value (the unique index says `coalesce(source, '')`)
    const match = found.find((session) => (session.source ?? "") === (source ?? ""));
    return match === undefined ? null : this.seen(match);
  }

  /** In a savepoint: losing the race (or the key being taken) undoes this insert and nothing else. */
  async addOnce(session: Session): Promise<boolean> {
    try {
      await savepoint(this.unit, async () => await this.add(session));
    } catch (error) {
      if (
        session.idempotencyKey === null ||
        (await this.byKey(session.trigger, session.source, session.idempotencyKey, { tenant: session.tenant })) === null
      ) {
        throw error; // not the key: something else is wrong
      }
      return false;
    }
    return true;
  }

  async countOfType(sessionType: string): Promise<number> {
    return await this.unit.count(SessionEntity, { sessionType });
  }

  async byIds(sessionIds: readonly string[]): Promise<readonly Session[]> {
    return (await byIds<Session>(this.unit, SessionEntity, [...new Set(sessionIds)])).map((session) => this.seen(session));
  }

  async childCounts(parentSessionIds: readonly string[]): Promise<ReadonlyMap<string, number>> {
    if (parentSessionIds.length === 0) {
      return new Map();
    }
    const rows = await select<{ parent: string; n: number | string }>(
      this.unit,
      `select parent_session_id as parent, count(*) as n from sessions where ${inList("parent_session_id", parentSessionIds).text} group by parent_session_id`,
      parentSessionIds,
    );
    return new Map(rows.map((row) => [row.parent, Number(row.n)] as const));
  }

  async childrenOfMany(parentSessionIds: readonly string[]): Promise<readonly Session[]> {
    if (parentSessionIds.length === 0) {
      return [];
    }
    const found = await this.unit.rows<Session>(SessionEntity, { parentSessionId: { $in: [...parentSessionIds] } }, { orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
    return found.map((session) => this.seen(session));
  }

  async childrenOf(parentSessionId: string, options: { readonly parentTurnId?: string | null } = {}): Promise<readonly Session[]> {
    const found = await this.unit.rows<Session>(
      SessionEntity,
      options.parentTurnId == null ? { parentSessionId } : { parentSessionId, parentTurnId: options.parentTurnId },
      { orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
    );
    return found.map((session) => this.seen(session));
  }

  async add(session: Session): Promise<void> {
    const now = this.unit.now();
    const stamped = { createdAt: session.createdAt ?? now, updatedAt: session.updatedAt ?? now };
    await this.unit.insert(SessionEntity, { ...session, ...stamped });
    await emitEvent(this.unit, EventType.SessionCreated, session.id, sessionData(session.id, session.title));
    Object.assign(session, stamped);
    this.seen(session);
  }

  /** Write the session as it is, and stamp `updatedAt`. A session that was never added is not an error: nothing is written. */
  async save(session: Session): Promise<void> {
    session.updatedAt = this.unit.now();
    await this.unit.update(SessionEntity, { id: session.id }, without(session, "id", "state"));
    await emitEvent(this.unit, EventType.SessionUpdated, session.id, sessionData(session.id, session.title));
    this.seen(session);
  }

  async move(session: Session, event: SessionMoveKind): Promise<boolean> {
    const to = sessionTarget(event);
    const at = this.unit.now();
    const won = await this.unit.race(SessionEntity, { id: session.id, state: { $in: [...sessionSources(event)] } }, { state: to, updatedAt: at });
    if (won !== 1) {
      return false;
    }
    session.state = to;
    session.updatedAt = at;
    this.unit.refresh(KIND, session.id, { state: to, updatedAt: at });
    await emitEvent(this.unit, EventType.SessionUpdated, session.id, sessionData(session.id, session.title));
    this.seen(session);
    return true;
  }

  /** Set the title and the run that set it, in one `UPDATE`; the session this repository returned shows it. */
  async setTitle(sessionId: string, title: string | null, runId: string | null): Promise<void> {
    await this.unit.update(SessionEntity, { id: sessionId }, { title, titleRunId: runId });
    this.unit.refresh(KIND, sessionId, { title, titleRunId: runId });
    await emitEvent(this.unit, EventType.SessionUpdated, sessionId, sessionData(sessionId, title));
  }

  async teamsOf(tenant: string, sessionIds: readonly string[]): Promise<ReadonlyMap<string, string | null>> {
    if (sessionIds.length === 0) {
      return new Map();
    }
    const found = await this.unit.rows<{ id: string; teamRef: string | null }>(SessionEntity, { tenant, id: { $in: [...sessionIds] } });
    return new Map(found.map((row) => [row.id, row.teamRef] as const));
  }

  async fillTeam(tenant: string, sessionIds: readonly string[], teamRef: string): Promise<number> {
    if (sessionIds.length === 0) {
      return 0;
    }
    const filled = await this.unit.update(SessionEntity, { tenant, id: { $in: [...sessionIds] }, teamRef: null }, { teamRef });
    for (const sessionId of sessionIds) {
      // a loaded copy shows what was written
      const row = await this.unit.one<{ tenant: string; teamRef: string | null }>(SessionEntity, { id: sessionId });
      if (row !== null && row.tenant === tenant && row.teamRef === teamRef) {
        this.unit.refresh(KIND, sessionId, { teamRef });
      }
    }
    return filled;
  }

  async delete(sessionId: string): Promise<number> {
    const deleted = await this.get(sessionId, { lock: true });
    // the tombstone names the project the session was bound to, so its members are told (read before the binding goes)
    const projectId = deleted === null ? null : ((await select<{ project_id: string }>(this.unit, "select project_id from session_projects where session_id = ?", [sessionId]))[0]?.project_id ?? null);
    const turnIds = (await this.unit.rows<{ id: string }>(SessionTurnEntity, { sessionId })).map((turn) => turn.id);
    const timelineIds = (await this.unit.rows<{ id: string }>(SessionTimelineEntity, { sessionId })).map((timeline) => timeline.id);
    const forks = await this.unit.count(SessionEntity, { forkedFromSessionId: sessionId });

    // a fork keeps its copy: only the pointers back into this session are let go
    await this.unit.update(SessionEntity, { forkedFromSessionId: sessionId }, { forkedFromSessionId: null, forkedFromTurnId: null });
    if (turnIds.length > 0) {
      await this.unit.update(SessionTurnEntity, { originTurnId: { $in: turnIds } }, { originTurnId: null });
    }
    // sessions, timelines and turns point at one another: let go of the cycle, then everything can go in order
    await this.unit.update(SessionEntity, { id: sessionId }, { activeTimelineId: null, forkedFromTurnId: null });
    await this.unit.update(SessionTimelineEntity, { sessionId }, { branchedFromTurnId: null });

    // what hangs off a turn, then off the session, by table name: those tables belong to other repositories. Vectors, jobs and
    // edges first: the jobs are found through the facts, edges and turn summaries they are about, and an edge points at a message
    await dropSessionOwners(this.unit, sessionId);
    const marks = turnIds.map(() => "?").join(", ");
    if (turnIds.length > 0) {
      for (const table of [
        "session_message_feedback",
        "session_turn_feedback",
        "session_applied_events",
        "session_tool_calls",
        "session_messages",
        "session_turn_summaries",
      ]) {
        await run(this.unit, `delete from ${table} where turn_id in (${marks})`, turnIds);
      }
    }
    await run(this.unit, "delete from session_operation_attempts where run_id in (select id from session_operation_runs where session_id = ?)", [sessionId]);
    for (const table of [
      "session_operation_runs",
      "session_file_units",
      "session_turn_traces",
      "session_summaries",
      "session_memories",
      "session_memory_changes",
      "session_requests",
      "session_settings",
      "session_agents",
      "session_views",
      "automation_scripts",
        "browser_automation_records",
      "computer_automation_records",
      "automation_artifact_writes",
      "automation_artifacts",
      "automation_runs",
      "automation_grants",
      "session_projects",
      "session_folders",
      "session_folder_prefs",
      "session_files",
    ]) {
      await run(this.unit, `delete from ${table} where session_id = ?`, [sessionId]);
    }
    await this.unit.delete(SessionJobEntity, { sessionId });
    if (timelineIds.length > 0) {
      await this.unit.delete(SessionTimelineTurnEntity, { timelineId: { $in: timelineIds } });
    }
    await this.unit.delete(SessionTurnEntity, { sessionId });
    await this.unit.delete(SessionTimelineEntity, { sessionId });
    await this.unit.delete(SessionEntity, { id: sessionId });
    // Unknown ids have no authority to announce. Keep the tombstone's tenant and owner after the row is gone.
    if (deleted !== null) {
      await emitEvent(this.unit, EventType.SessionDeleted, sessionId, { session_id: sessionId, tenant: deleted.tenant, owner_id: deleted.ownerId, ...(projectId === null ? {} : { project_id: projectId }) });
    }
    return forks;
  }
}
