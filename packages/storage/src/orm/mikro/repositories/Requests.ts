
import { AiCallerKind, TurnTrigger } from "@agent-harness/core";
import {
  ASSIGNMENT_FOLLOW_UP,
  DELEGATE_FOLLOW_UP,
  REQUEST_ATTEMPT,
  RequestEventKind,
  type SessionRequest,
  SessionRequestKind,
  SessionRequestState,
  requestSources,
  requestTarget,
  TRUSTED_ORIGIN,
} from "@agent-harness/sessions";
import { TRUSTED_WAKE_METADATA } from "@agent-harness/sessions/services";
import type { ISessionRequestRepository, QueuedAttemptQuery } from "@agent-harness/sessions/repositories/Requests";
import { EventType } from "@agent-harness/event-bus";
import { SessionRequestEntity } from "../Entities";
import type { MikroUnit } from "../Unit";
import { emitEvent } from "./Emit";
import { inList, select, without } from "./Support";

export const TurnQueueChange = {
  Queued: "queued",
  Withdrawn: "withdrawn",
  Promoted: "promoted",
  Edited: "edited",
  Moved: "moved",
  Dropped: "dropped",
  Taken: "taken",
} as const;
export type TurnQueueChange = (typeof TurnQueueChange)[keyof typeof TurnQueueChange];

const MOVE_CHANGE = {
  [RequestEventKind.Apply]: TurnQueueChange.Promoted,
  [RequestEventKind.Coalesce]: TurnQueueChange.Dropped,
  [RequestEventKind.Expire]: TurnQueueChange.Dropped,
  [RequestEventKind.Drop]: TurnQueueChange.Dropped,
  [RequestEventKind.Withdraw]: TurnQueueChange.Withdrawn,
} as const satisfies Record<RequestEventKind, TurnQueueChange>;

export class MikroSessionRequestRepository implements ISessionRequestRepository {
  constructor(private readonly unit: MikroUnit) {}

  async add(request: SessionRequest): Promise<void> {
    request.createdAt ??= this.unit.now();
    await this.unit.insert(SessionRequestEntity, request);
    await this.emit(request, TurnQueueChange.Queued);
  }

  private async emit(request: SessionRequest, change: TurnQueueChange): Promise<void> {
    await emitEvent(this.unit, EventType.TurnQueueChanged, request.sessionId, { session_id: request.sessionId, request_id: request.id, change });
  }

  async get(requestId: string): Promise<SessionRequest | null> {
    return await this.unit.one<SessionRequest>(SessionRequestEntity, { id: requestId });
  }

  async save(request: SessionRequest): Promise<void> {
    await this.unit.update(SessionRequestEntity, { id: request.id }, without(request, "id", "state"));
  }

  async move(request: SessionRequest, event: RequestEventKind): Promise<boolean> {
    const to = requestTarget(event);
    const won = await this.unit.race(
      SessionRequestEntity,
      { id: request.id, state: { $in: [...requestSources(event)] } },
      { ...without(request, "id", "state"), state: to },
    );
    if (won !== 1) {
      return false;
    }
    request.state = to;
    const change = event === RequestEventKind.Apply && request.appliedToTurnId !== null ? TurnQueueChange.Taken : MOVE_CHANGE[event];
    await this.emit(request, change);
    return true;
  }

  async saveWhileQueued(request: SessionRequest): Promise<boolean> {
    const won = await this.unit.race(SessionRequestEntity, { id: request.id, state: SessionRequestState.Queued }, without(request, "id", "state"));
    if (won !== 1) return false;
    await this.emit(request, TurnQueueChange.Edited);
    return true;
  }

  async resequence(moved: SessionRequest, seats: readonly { readonly id: string; readonly seq: number }[]): Promise<void> {
    const queued = { state: SessionRequestState.Queued };
    for (const [index, seat] of seats.entries()) {
      await this.unit.update(SessionRequestEntity, { id: seat.id, ...queued }, { seq: -(index + 1) });
    }
    for (const seat of seats) {
      await this.unit.update(SessionRequestEntity, { id: seat.id, ...queued }, { seq: seat.seq });
    }
    moved.seq = seats.find((seat) => seat.id === moved.id)?.seq ?? moved.seq;
    await this.emit(moved, TurnQueueChange.Moved);
  }

  async locked(requestId: string): Promise<SessionRequest | null> {
    return await this.unit.one<SessionRequest>(SessionRequestEntity, { id: requestId }, "update");
  }

  async nextSeq(sessionId: string): Promise<number> {
    const last = await this.unit.rows<SessionRequest>(SessionRequestEntity, { sessionId }, { orderBy: { seq: "desc" }, limit: 1 });
    return (last[0]?.seq ?? 0) + 1;
  }

  async byKey(sessionId: string, key: string): Promise<SessionRequest | null> {
    return await this.unit.one<SessionRequest>(SessionRequestEntity, { sessionId, idempotencyKey: key });
  }

  async queued(sessionId: string): Promise<readonly SessionRequest[]> {
    return await this.unit.rows<SessionRequest>(
      SessionRequestEntity,
      { sessionId, state: SessionRequestState.Queued, kind: { $ne: SessionRequestKind.Answer } },
      { orderBy: { seq: "asc" } },
    );
  }

  async queuedAttempts(query: QueuedAttemptQuery): Promise<readonly SessionRequest[]> {
    if (query.states.length === 0 || query.limit <= 0) {
      return [];
    }
    const state =
      this.unit.dialect === "postgres"
        ? `((session_requests.options::json -> '${REQUEST_ATTEMPT}') ->> 'state')`
        : `json_extract(session_requests.options, '$."${REQUEST_ATTEMPT}"."state"')`;
    const after = query.afterId ?? null;
    const cursor = after === null ? "" : " and session_requests.id > ?";
    const sql = `select session_requests.* from session_requests where session_requests.state = ? and ${state} in (${query.states.map(() => "?").join(", ")})${cursor} order by session_requests.id asc limit ?`;
    const params = [
      SessionRequestState.Queued,
      ...query.states,
      ...(after === null ? [] : [after]),
      Math.max(1, Math.trunc(query.limit)),
    ];
    return await this.unit.selectRows<SessionRequest>(SessionRequestEntity, sql, params);
  }

  async steers(sessionId: string): Promise<readonly SessionRequest[]> {
    return await this.ofKind(sessionId, SessionRequestKind.Steer);
  }

  async answers(sessionId: string): Promise<readonly SessionRequest[]> {
    return await this.ofKind(sessionId, SessionRequestKind.Answer);
  }

  private async ofKind(sessionId: string, kind: SessionRequestKind): Promise<readonly SessionRequest[]> {
    return await this.unit.rows<SessionRequest>(
      SessionRequestEntity,
      { sessionId, state: SessionRequestState.Queued, kind },
      { orderBy: { seq: "asc" }, lock: "skip" },
    );
  }

  async depth(sessionId: string): Promise<number> {
    const withoutOrigin = this.unit.dialect === "postgres"
      ? `((session_requests.options::json -> '${TRUSTED_ORIGIN}') is null)`
      : `(json_extract(session_requests.options, '$."${TRUSTED_ORIGIN}"') is null)`;
    const rows = await select<{ count: number | string }>(
      this.unit,
      `select count(*) as count from session_requests where session_requests.session_id = ? and session_requests.state = ? and session_requests.kind <> ? and ${withoutOrigin}`,
      [sessionId, SessionRequestState.Queued, SessionRequestKind.Answer],
    );
    return Number(rows[0]?.count ?? 0);
  }

  async ofSession(sessionId: string, options: { readonly limit?: number } = {}): Promise<readonly SessionRequest[]> {
    return await this.unit.rows<SessionRequest>(SessionRequestEntity, { sessionId }, { orderBy: { seq: "desc" }, limit: options.limit ?? 200 });
  }

  async appliedTo(sessionId: string, turnId: string): Promise<readonly SessionRequest[]> {
    return await this.unit.rows<SessionRequest>(SessionRequestEntity, { sessionId, appliedToTurnId: turnId }, { orderBy: { seq: "asc" } });
  }

  async expired(now: Date, options: { readonly limit: number }): Promise<readonly SessionRequest[]> {
    return await this.unit.rows<SessionRequest>(
      SessionRequestEntity,
      { state: SessionRequestState.Queued, expiresAt: { $ne: null, $lte: now } },
      { orderBy: { expiresAt: "asc" }, limit: options.limit, lock: "skip" },
    );
  }

  async lastUserRequestAt(sessionIds: readonly string[]): Promise<ReadonlyMap<string, Date>> {
    const ids = [...new Set(sessionIds)];
    if (ids.length === 0) {
      return new Map();
    }
    const postgres = this.unit.dialect === "postgres";
    const metadata = (key: string): string =>
      postgres
        ? `((session_requests.options::json -> 'metadata') ->> '${key}')`
        : `json_extract(session_requests.options, '$."metadata"."${key}"')`;
    const notFlag = (key: string): string =>
      postgres
        ? `coalesce((session_requests.options::json) ->> '${key}', 'false') <> 'true'`
        : `coalesce(json_extract(session_requests.options, '$."${key}"'), 0) <> 1`;
    const withoutOrigin = postgres
      ? `((session_requests.options::json -> '${TRUSTED_ORIGIN}') is null)`
      : `(json_extract(session_requests.options, '$."${TRUSTED_ORIGIN}"') is null)`;
    const inSessions = inList("session_requests.session_id", ids);
    const sql =
      `select session_requests.session_id as session_id, max(session_requests.created_at) as last_at ` +
      `from session_requests where ${inSessions.text} and session_requests.author_kind = ? and session_requests.kind in (?, ?) ` +
      `and coalesce(${metadata("trigger")}, '') <> ? and ${notFlag(ASSIGNMENT_FOLLOW_UP)} and ${notFlag(DELEGATE_FOLLOW_UP)} ` +
      `and ${metadata(TRUSTED_WAKE_METADATA)} is null and ${withoutOrigin} ` +
      `group by session_requests.session_id`;
    const rows = await select<{ session_id: string; last_at: number | string | null }>(this.unit, sql, [
      ...inSessions.params,
      AiCallerKind.User,
      SessionRequestKind.Message,
      SessionRequestKind.Steer,
      TurnTrigger.JobResult,
    ]);
    return new Map(
      rows.flatMap((row) => (row.last_at === null ? [] : [[row.session_id, new Date(Number(row.last_at))] as const])),
    );
  }
}
