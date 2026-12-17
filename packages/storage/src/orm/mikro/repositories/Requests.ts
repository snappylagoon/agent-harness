/**
 * `MikroSessionRequestRepository`: `ISessionRequestRepository` over MikroORM (all methods). There is no row lock to hold on SQLite
 * (one writer), so `locked` is `get` there; over PostgreSQL a lock is `FOR UPDATE`, `SKIP LOCKED` for the scans.
 */

import {
  RequestEventKind,
  type SessionRequest,
  SessionRequestKind,
  SessionRequestState,
  requestSources,
  requestTarget,
} from "@agent-harness/sessions";
import type { ISessionRequestRepository } from "@agent-harness/sessions/repositories/Requests";
import { EventType } from "@agent-harness/event-bus";
import { SessionRequestEntity } from "../Entities";
import type { MikroUnit } from "../Unit";
import { emitEvent } from "./Emit";
import { without } from "./Support";

/** What happened to a queued request, as told by `turn_queue.changed` (`change`). */
export const TurnQueueChange = {
  Queued: "queued",
  Withdrawn: "withdrawn",
  Promoted: "promoted",
  Edited: "edited",
  Dropped: "dropped",
  /** Applied into a turn already running (a steer or an answer), not a turn of its own. */
  Taken: "taken",
} as const;
export type TurnQueueChange = (typeof TurnQueueChange)[keyof typeof TurnQueueChange];

/** One row per request event: `apply` is `promoted`, or `taken` when it was applied into a running turn (`appliedToTurnId`, see `move`). */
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

  /** `FOR UPDATE` over PostgreSQL; over SQLite (one writer) it is `get`. */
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
      // one being withdrawn is left for this time
      { orderBy: { seq: "asc" }, lock: "skip" },
    );
  }

  async depth(sessionId: string): Promise<number> {
    return await this.unit.count(SessionRequestEntity, {
      sessionId,
      state: SessionRequestState.Queued,
      kind: { $ne: SessionRequestKind.Answer },
    });
  }

  async ofSession(sessionId: string, options: { readonly limit?: number } = {}): Promise<readonly SessionRequest[]> {
    return await this.unit.rows<SessionRequest>(SessionRequestEntity, { sessionId }, { orderBy: { seq: "desc" }, limit: options.limit ?? 200 });
  }

  async expired(now: Date, options: { readonly limit: number }): Promise<readonly SessionRequest[]> {
    return await this.unit.rows<SessionRequest>(
      SessionRequestEntity,
      { state: SessionRequestState.Queued, expiresAt: { $ne: null, $lte: now } },
      { orderBy: { expiresAt: "asc" }, limit: options.limit, lock: "skip" },
    );
  }
}
