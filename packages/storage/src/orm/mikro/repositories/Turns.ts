
import { raw } from "@mikro-orm/core";

import { missingCause } from "@agent-harness/agent/Authoring";
import { decimalAdd } from "@agent-harness/agent";
import {
  CANCELLABLE_TURN_STATES,
  HELD_TURN_STATES,
  SUSPENDED_TURN_STATES,
  type SessionTurn,
  SessionState,
  SessionTurnState,
  type TurnActionKind,
  type TurnEvent,
  TurnActionKind as ActionKind,
  TurnEventKind,
  WAITING_TURN_STATES,
  WORKING_TURN_STATES,
  turnSources,
  turnTarget,
} from "@agent-harness/sessions";
import type { ISessionTurnRepository, SessionUsage, TurnLiveness, UsageFilter, UsageRow, WorkingTurn } from "@agent-harness/sessions/RepositoryContracts";
import { UsageGroup, causeColumns, fillMissingCause, sessionUsage } from "@agent-harness/sessions/RepositoryRuntime";
import { EventType, type EventTypeName } from "@agent-harness/event-bus";
import { decodeJson } from "../../../Json";
import { SessionApprovalAskEntity, SessionTurnActionEntity, SessionTurnEntity } from "../Entities";
import type { Dialect, MikroUnit } from "../Unit";
import { emitEvent, type EmitOptions } from "./Emit";
import { OPEN_TURN_STATES, type Sql, allOf, effectiveAgent, inList, jsonKey, select, visibilityClause, without } from "./Support";

const OPEN_SESSIONS: readonly SessionState[] = [SessionState.Active];

const KIND = "turn";

function columnsOf(turn: SessionTurn): Record<string, unknown> {
  return without(turn, "id", "state", "cancelRequestedAt", "cancelReason", "lastAppliedSeq");
}

function causeOrFill(cause: Readonly<Record<string, unknown>> | null | undefined, where: string): Record<string, unknown> {
  return cause !== null && cause !== undefined && Object.keys(cause).length > 0 ? { ...cause } : causeColumns(missingCause(where));
}

export function overFilter(dialect: Dialect, where: UsageFilter): (Sql | undefined)[] {
  return [
    visibilityClause(dialect, where.visible),
    where.ownerId == null ? undefined : { text: "sessions.owner_id = ?", params: [where.ownerId] },
    where.agentRef == null ? undefined : { text: `${effectiveAgent()} = ?`, params: [where.agentRef] },
    where.sessionType == null ? undefined : { text: "sessions.session_type = ?", params: [where.sessionType] },
    where.trigger == null ? undefined : { text: "sessions.trigger = ?", params: [where.trigger] },
    where.source == null ? undefined : { text: "sessions.source = ?", params: [where.source] },
    ...Object.entries(where.labels ?? {}).map(([key, value]) => ({ text: `${jsonKey(dialect, "sessions.labels", key)} = ?`, params: [value] })),
  ];
}

type UsageSource = {
  readonly sessionId: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly costUsd: string | null;
  readonly endedAt: number | null;
  readonly ownerId: string;
  readonly agentRef: string;
  readonly sessionType: string;
  readonly trigger: string;
  readonly source: string | null;
  readonly harness: string | null;
  readonly labels: Record<string, string>;
};

function decimalCompare(a: string, b: string): number {
  const difference = decimalAdd(a, b.startsWith("-") ? b.slice(1) : `-${b}`);
  if (difference.startsWith("-")) {
    return -1;
  }
  return /^0(\.0+)?$/.test(difference) ? 0 : 1;
}

const USAGE_FIELDS = ["sessionId", "inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens", "costUsd", "endedAt"] as const;
type TurnUsageFields = Pick<SessionTurn, (typeof USAGE_FIELDS)[number]>;

function usageOf(rows: readonly TurnUsageFields[]): SessionUsage {
  return sessionUsage({
    turns: rows.length,
    tokens: rows.reduce((total, row) => total + row.inputTokens + row.outputTokens, 0),
    inputTokens: rows.reduce((total, row) => total + row.inputTokens, 0),
    outputTokens: rows.reduce((total, row) => total + row.outputTokens, 0),
    cacheReadTokens: rows.reduce((total, row) => total + row.cacheReadTokens, 0),
    cacheWriteTokens: rows.reduce((total, row) => total + row.cacheWriteTokens, 0),
    costUsd: decimalSum(rows.map((row) => row.costUsd)),
    unpricedTurns: rows.filter((row) => row.costUsd === null && row.endedAt !== null).length,
  });
}

function decimalSum(values: Iterable<string | null | undefined>): string {
  let total = "0";
  for (const value of values) {
    if (value !== null && value !== undefined) {
      total = decimalAdd(total, value);
    }
  }
  return total;
}

export class MikroSessionTurnRepository implements ISessionTurnRepository {
  constructor(private readonly unit: MikroUnit) {}

  private async announce(turn: Pick<SessionTurn, "id" | "sessionId" | "state">, type: EventTypeName, extra: Record<string, unknown> = {}, options?: EmitOptions): Promise<void> {
    const kind = type === EventType.TurnStarted ? ActionKind.Start : type === EventType.TurnCancelled ? ActionKind.Cancel : null;
    const actor = kind === null ? {} : await this.actorOf(turn.id, kind);
    await emitEvent(this.unit, type, turn.sessionId, { session_id: turn.sessionId, turn_id: turn.id, state: turn.state, ...actor, ...extra }, options);
  }

  private async actorOf(turnId: string, kind: TurnActionKind): Promise<{ actor_id: string | null; actor_kind: string | null }> {
    const [row] = await this.unit.rows<{ actorId: string | null; actorKind: string | null }>(
      SessionTurnActionEntity,
      { turnId, kind },
      { orderBy: { at: "desc", id: "desc" }, limit: 1 },
    );
    return { actor_id: row?.actorId ?? null, actor_kind: row?.actorKind ?? null };
  }

  private async announceOf(turnId: string, type: EventTypeName): Promise<void> {
    const turn = await this.row(turnId);
    if (turn !== null) {
      await this.announce(turn, type);
    }
  }

  private async announceWaiting(turn: SessionTurn, suspended = false): Promise<void> {
    const waiting = (turn.suspension as { waiting?: readonly { kind: string; ask: { id: string } }[] }).waiting?.[0];
    let askId: string | null = waiting?.ask.id ?? null;
    if (askId === null) {
      const [ask] = await this.unit.rows<{ askId: string }>(SessionApprovalAskEntity, { raisedTurnId: turn.id, state: "pending" }, { orderBy: { createdAt: "desc" }, limit: 1 });
      askId = ask?.askId ?? null;
    }
    const reason = waiting?.kind ?? (turn.state === SessionTurnState.AwaitingApproval ? "approval" : "question");
    await this.announce(turn, EventType.TurnWaiting, { reason, ask_id: askId, ...(suspended ? { suspended: true } : {}) });
  }

  async personAsked(turn: SessionTurn, kind: "question" | "approval", askId: string): Promise<void> {
    const type = kind === "question" ? EventType.SessionQuestionAsked : EventType.SessionApprovalAsked;
    await this.announce(turn, type, { ask_id: askId });
  }

  private async announceEnd(turn: SessionTurn): Promise<void> {
    switch (turn.state) {
      case SessionTurnState.Canceled:
        return await this.announce(turn, EventType.TurnCancelled);
      case SessionTurnState.Failed:
        return await this.announce(turn, EventType.TurnFailed);
      default:
        return await this.announce(turn, EventType.TurnEnded, { outcome: turn.state });
    }
  }

  private seen(turn: SessionTurn): SessionTurn {
    return this.unit.remember(KIND, turn.id, turn);
  }

  private async row(turnId: string): Promise<SessionTurn | null> {
    return await this.unit.one<SessionTurn>(SessionTurnEntity, { id: turnId });
  }

  private async changed(happened: boolean, turnId: string): Promise<boolean> {
    if (happened) {
      this.unit.refresh(KIND, turnId, await this.row(turnId));
    }
    return happened;
  }

  async get(turnId: string): Promise<SessionTurn | null> {
    const found = await this.row(turnId);
    return found === null ? null : this.seen(found);
  }

  async byExternalRef(tenant: string, externalRef: string): Promise<SessionTurn | null> {
    const found = await this.unit.one<SessionTurn>(SessionTurnEntity, { tenant, externalRef });
    return found === null ? null : this.seen(found);
  }

  async add(turn: SessionTurn): Promise<void> {
    await this.unit.insert(SessionTurnEntity, turn);
    this.seen(turn);
    if (turn.state === SessionTurnState.Running) {
      await this.announce(turn, EventType.TurnStarted);
    }
  }

  async save(turn: SessionTurn): Promise<void> {
    await this.unit.update(SessionTurnEntity, { id: turn.id }, columnsOf(turn));
    this.seen(turn);
  }

  async lockForUsage(turnId: string): Promise<SessionTurnState | null> {
    const [row] = await this.unit.rows<SessionTurn>(SessionTurnEntity, { id: turnId }, { lock: "update", limit: 1 });
    return row?.state ?? null;
  }

  async settleUsage(turnId: string, cost: { readonly costUsd: string | null; readonly unpricedMessages: number }): Promise<void> {
    await this.unit.update(SessionTurnEntity, { id: turnId }, { costUsd: cost.costUsd, unpricedMessages: cost.unpricedMessages });
    const turn = await this.row(turnId);
    if (turn !== null) {
      this.unit.refresh(KIND, turnId, turn);
      await this.announce(turn, EventType.TurnUsageChanged);
    }
  }

  async move(turn: SessionTurn, event: TurnEvent, guard: { readonly lastEventAt?: Date | null } = {}): Promise<boolean> {
    const to = turnTarget(event);
    if (to === null) {
      return false;
    }
    const was = turn.state;
    turn.state = to;
    fillMissingCause(turn, { where: "turns.move" });
    const won = await this.unit.race(
      SessionTurnEntity,
      { id: turn.id, state: { $in: [...turnSources(event)] }, ...(guard.lastEventAt === undefined ? {} : { lastEventAt: guard.lastEventAt }) },
      { ...columnsOf(turn), state: to },
    );
    if (won !== 1) {
      turn.state = was;
      return false;
    }
    this.seen(turn);
    switch (event.kind) {
      case TurnEventKind.Claim:
      case TurnEventKind.ReleaseApproval:
        await this.announce(turn, EventType.TurnStarted);
        break;
      case TurnEventKind.HoldApproval:
        if (!event.askAnnouncedSeparately) await this.announceWaiting(turn);
        break;
      case TurnEventKind.Suspend:
        if (to === SessionTurnState.AwaitingInput) {
          await this.announceWaiting(turn, true);
        }
        break;
      case TurnEventKind.End:
      case TurnEventKind.CancelPending:
      case TurnEventKind.CancelWaiting:
        await this.announceEnd(turn);
        break;
      default:
        break;
    }
    return true;
  }

  async touch(turnId: string, at: Date): Promise<boolean> {
    const beat = await this.unit.race(SessionTurnEntity, { id: turnId, state: { $in: [...HELD_TURN_STATES] } }, { lastEventAt: at });
    if (beat === 1) {
      this.unit.refresh(KIND, turnId, { lastEventAt: at });
    }
    return beat === 1;
  }

  async usage(sessionId: string): Promise<SessionUsage> {
    return usageOf(await this.unit.rows<TurnUsageFields>(SessionTurnEntity, { sessionId }, { fields: USAGE_FIELDS }));
  }

  async usageOfSessions(sessionIds: readonly string[]): Promise<ReadonlyMap<string, SessionUsage>> {
    if (sessionIds.length === 0) {
      return new Map();
    }
    const rows = await this.unit.rows<TurnUsageFields>(SessionTurnEntity, { sessionId: { $in: [...new Set(sessionIds)] } }, { fields: USAGE_FIELDS });
    const grouped = new Map<string, TurnUsageFields[]>();
    for (const row of rows) {
      const turns = grouped.get(row.sessionId);
      if (turns === undefined) grouped.set(row.sessionId, [row]);
      else turns.push(row);
    }
    return new Map([...grouped].map(([sessionId, turns]) => [sessionId, usageOf(turns)] as const));
  }

  async onTimelines(timelineIds: readonly string[]): Promise<ReadonlyMap<string, readonly SessionTurn[]>> {
    if (timelineIds.length === 0) {
      return new Map();
    }
    const members = await this.unit.selectRows<SessionTurn & { timelineId: string }>(
      SessionTurnEntity,
      `select t.*, m.timeline_id as "timelineId" from session_timeline_turns m join session_turns t on t.id = m.turn_id
        where ${inList("m.timeline_id", timelineIds).text} order by m.depth asc`,
      timelineIds,
      "timelineId",
    );
    const out = new Map<string, SessionTurn[]>();
    const seen = new Map<string, SessionTurn>();
    for (const { timelineId, ...row } of members) {
      const turn = seen.get(row.id) ?? this.seen(row);
      seen.set(row.id, turn);
      const turns = out.get(timelineId);
      if (turns === undefined) out.set(timelineId, [turn]);
      else turns.push(turn);
    }
    return out;
  }

  async stateOf(turnId: string): Promise<SessionTurnState | null> {
    return (await this.row(turnId))?.state ?? null;
  }

  async holderOf(turnId: string): Promise<string | null> {
    return (await this.row(turnId))?.claimedBy ?? null;
  }


  async claim(turnId: string, worker: string, at: Date): Promise<boolean> {
    return (await this.claimTurn(turnId, worker, at)) !== null;
  }

  private async claimTurn(turnId: string, worker: string, at: Date, options?: EmitOptions): Promise<SessionTurn | null> {
    const taken = await this.unit.race(
      SessionTurnEntity,
      { id: turnId, state: { $in: [...turnSources({ kind: TurnEventKind.Claim })] } },
      {
        state: turnTarget({ kind: TurnEventKind.Claim }),
        claimedBy: worker,
        startedAt: raw("coalesce(started_at, ?)", [at.getTime()]),
        lastEventAt: at,
      },
    );
    if (taken !== 1) return null;
    const turn = await this.row(turnId);
    if (turn === null) return null;
    this.unit.refresh(KIND, turnId, turn);
    await this.announce(turn, EventType.TurnStarted, {}, options);
    return turn;
  }

  async updateActivity(turn: SessionTurn, snapshot: SessionTurn["snapshot"]): Promise<boolean> {
    const changed = await this.unit.race(
      SessionTurnEntity,
      { id: turn.id, claimedBy: turn.claimedBy, state: { $in: [...WORKING_TURN_STATES] } },
      { snapshot },
    );
    if (changed !== 1) return false;
    await this.announce(turn, EventType.TurnActivityChanged);
    return true;
  }

  async working(): Promise<readonly WorkingTurn[]> {
    // The first term is the predicate of the one-open-turn partial index, written out so the read does not scan the ended turns.
    const open = OPEN_TURN_STATES.map((state) => `'${state}'`).join(", ");
    const wanted = inList("state", [...WORKING_TURN_STATES]);
    const rows = await select<{ id: string; session_id: string }>(
      this.unit,
      `select id, session_id from session_turns where state in (${open}) and ${wanted.text}`,
      wanted.params,
    );
    return rows.map((row) => ({ turnId: row.id, sessionId: row.session_id }));
  }

  async anyPending(): Promise<boolean> {
    const where = allOf([{ text: "session_turns.state = ?", params: [SessionTurnState.Pending] }, inList("sessions.state", [...OPEN_SESSIONS])]);
    const [found] = await select<{ id: string }>(
      this.unit,
      `select session_turns.id as id from session_turns inner join sessions on sessions.id = session_turns.session_id where ${where.text} limit 1`,
      where.params,
    );
    return found !== undefined;
  }

  async claimNext(
    worker: string,
    at: Date,
    options: { readonly metadata?: Readonly<Record<string, string>> | null; readonly skipMetadataKeys?: readonly string[] } = {},
  ): Promise<SessionTurn | null> {
    const held = Object.entries(options.metadata ?? {}).map(([key, value]) => ({
      text: `${jsonKey(this.unit.dialect, "session_turns.metadata", key)} = ?`,
      params: [value],
    }));
    const skipped = (options.skipMetadataKeys ?? []).map((key) => ({ text: `${jsonKey(this.unit.dialect, "session_turns.metadata", key)} is null`, params: [] }));
    const states = inList("sessions.state", [...OPEN_SESSIONS]);
    const where = allOf([{ text: "session_turns.state = ?", params: [SessionTurnState.Pending] }, states, ...held, ...skipped]);
    const [oldest] = await select<{ id: string; tenant: string; owner_id: string }>(
      this.unit,
      `select session_turns.id as id, sessions.tenant, sessions.owner_id from session_turns inner join sessions on sessions.id = session_turns.session_id ` +
        `where ${where.text} order by session_turns.last_event_at asc nulls first limit 1${this.unit.lockClause("skip", "session_turns")}`,
      where.params,
    );
    if (oldest === undefined) return null;
    const provenance = this.unit.dialect === "sqlite" ? { tenant: oldest.tenant, ownerId: oldest.owner_id } : undefined;
    const turn = await this.claimTurn(oldest.id, worker, at, provenance);
    return turn === null ? null : this.seen(turn);
  }

  async current(sessionId: string): Promise<SessionTurn | null> {
    const [found] = await this.unit.rows<SessionTurn>(SessionTurnEntity, { sessionId, state: { $in: [...OPEN_TURN_STATES] } }, { limit: 1 });
    return found === undefined ? null : this.seen(found);
  }

  async resolve(turnId: string, resolutions: readonly Record<string, unknown>[], at: Date): Promise<boolean> {
    const taken = await this.unit.race(
      SessionTurnEntity,
      { id: turnId, state: { $in: [...turnSources({ kind: TurnEventKind.Resolve })] } },
      { state: turnTarget({ kind: TurnEventKind.Resolve }), resolutions: [...resolutions], claimedBy: null, lastEventAt: at },
    );
    return await this.changed(taken === 1, turnId);
  }

  async cancelWaiting(
    turnId: string,
    at: Date,
    reason: string,
    options: { readonly cause?: Readonly<Record<string, unknown>> | null } = {},
  ): Promise<boolean> {
    const closed = await this.unit.race(
      SessionTurnEntity,
      { id: turnId, state: { $in: [...turnSources({ kind: TurnEventKind.CancelWaiting })] } },
      {
        state: SessionTurnState.Canceled,
        endedAt: at,
        cancelRequestedAt: at,
        cancelReason: reason,
        ...causeOrFill(options.cause, "turns.cancel_waiting"),
      },
    );
    const happened = await this.changed(closed === 1, turnId);
    if (happened) {
      await this.announceOf(turnId, EventType.TurnCancelled);
    }
    return happened;
  }

  async awaitingDue(now: Date, options: { readonly limit: number }): Promise<readonly SessionTurn[]> {
    const rows = await this.unit.rows<SessionTurn>(
      SessionTurnEntity,
      { state: { $in: [...SUSPENDED_TURN_STATES] }, deadlineAt: { $ne: null, $lte: now } },
      { orderBy: { deadlineAt: "asc" }, limit: options.limit, lock: "skip" },
    );
    return rows.map((turn) => this.seen(turn));
  }

  async cancelPending(
    turnId: string,
    at: Date,
    reason: string,
    options: { readonly cause?: Readonly<Record<string, unknown>> | null } = {},
  ): Promise<boolean> {
    const closed = await this.unit.race(
      SessionTurnEntity,
      { id: turnId, state: { $in: [...turnSources({ kind: TurnEventKind.CancelPending })] } },
      {
        state: SessionTurnState.Canceled,
        endedAt: at,
        cancelRequestedAt: at,
        cancelReason: reason,
        ...causeOrFill(options.cause, "turns.cancel_pending"),
      },
    );
    const happened = await this.changed(closed === 1, turnId);
    if (happened) {
      await this.announceOf(turnId, EventType.TurnCancelled);
    }
    return happened;
  }

  async markCancel(turnId: string, at: Date, reason: string): Promise<boolean> {
    const marked = await this.unit.race(
      SessionTurnEntity,
      { id: turnId, state: { $in: [...CANCELLABLE_TURN_STATES] }, cancelRequestedAt: null },
      { cancelRequestedAt: at, cancelReason: reason },
    );
    if (marked === 1) {
      const turn = await this.row(turnId);
      if (turn !== null) {
        await this.announce(turn, EventType.TurnCancelRequested, { reason_code: reason, ...(await this.actorOf(turnId, ActionKind.Cancel)) });
        this.unit.refresh(KIND, turnId, turn);
      }
    }
    return marked === 1;
  }

  async liveness(turnId: string): Promise<TurnLiveness | null> {
    const found = await this.row(turnId);
    if (found === null) {
      return null;
    }
    return { state: found.state, cancelReason: found.cancelRequestedAt === null ? null : found.cancelReason || "canceled" };
  }

  async reload(turn: SessionTurn): Promise<void> {
    const fresh = await this.row(turn.id);
    if (fresh !== null) {
      Object.assign(turn, fresh);
    }
  }

  async stale(before: Date, options: { readonly limit: number }): Promise<readonly SessionTurn[]> {
    const held = inList("state", [...HELD_TURN_STATES]);
    const lastSign = "coalesce(last_event_at, started_at)";
    const rows = await this.unit.selectRows<SessionTurn>(
      SessionTurnEntity,
      `select session_turns.* from session_turns where ${held.text} and ${lastSign} < ? order by ${lastSign} limit ?${this.unit.lockClause("skip")}`,
      [...held.params, before.getTime(), options.limit],
    );
    return rows.map((turn) => this.seen(turn));
  }

  async activeByState(where: UsageFilter): Promise<ReadonlyMap<SessionTurnState, number>> {
    const clause = allOf([inList("session_turns.state", [...OPEN_TURN_STATES]), ...overFilter(this.unit.dialect, where)]);
    const rows = await select<{ state: SessionTurnState; n: number }>(
      this.unit,
      `select session_turns.state as state, count(*) as n from session_turns inner join sessions on sessions.id = session_turns.session_id ` +
        `where ${clause.text} group by session_turns.state`,
      clause.params,
    );
    return new Map(rows.map((row) => [row.state, Number(row.n)] as const));
  }

  async waiting(where: UsageFilter, options: { readonly limit: number; readonly offset: number }): Promise<readonly SessionTurn[]> {
    const clause = allOf([inList("session_turns.state", [...WAITING_TURN_STATES]), ...overFilter(this.unit.dialect, where)]);
    const since = "coalesce(session_turns.suspended_at, session_turns.started_at)";
    const rows = await this.unit.selectRows<SessionTurn>(
      SessionTurnEntity,
      `select session_turns.* from session_turns inner join sessions on sessions.id = session_turns.session_id where ${clause.text} ` +
        `order by ${since}, session_turns.id limit ? offset ?`,
      [...clause.params, options.limit, options.offset],
    );
    return rows.map((turn) => this.seen(turn));
  }

  async usageReport(
    where: UsageFilter,
    options: {
      readonly group: UsageGroup;
      readonly labelKey?: string | null;
      readonly startedFrom?: Date | null;
      readonly startedTo?: Date | null;
    },
  ): Promise<readonly UsageRow[]> {
    const labelKey = options.labelKey ?? null;
    const keyOf = (row: UsageSource): string | null => {
      switch (options.group) {
        case UsageGroup.None:
          return null;
        case UsageGroup.Owner:
          return row.ownerId;
        case UsageGroup.Agent:
          return row.agentRef;
        case UsageGroup.Type:
          return row.sessionType;
        case UsageGroup.Trigger:
          return row.trigger;
        case UsageGroup.Source:
          return row.source;
        case UsageGroup.Harness:
          return row.harness ?? "internal";
        case UsageGroup.Label:
          return labelKey === null ? null : (row.labels[labelKey] ?? null);
      }
    };
    const clause = allOf([
      { text: "session_turns.started_at is not null", params: [] },
      { text: "session_turns.origin_turn_id is null", params: [] },
      ...overFilter(this.unit.dialect, where),
      options.startedFrom == null ? undefined : { text: "session_turns.started_at >= ?", params: [options.startedFrom.getTime()] },
      options.startedTo == null ? undefined : { text: "session_turns.started_at < ?", params: [options.startedTo.getTime()] },
    ]);
    const found = await select<Record<string, unknown>>(
      this.unit,
      `select session_turns.session_id as "sessionId", session_turns.input_tokens as "inputTokens", session_turns.output_tokens as "outputTokens", ` +
        `session_turns.cost_usd as "costUsd", session_turns.ended_at as "endedAt", session_turns.harness as harness, sessions.owner_id as "ownerId", ${effectiveAgent()} as "agentRef", ` +
        `sessions.session_type as "sessionType", sessions."trigger" as "trigger", sessions.source as source, sessions.labels as labels ` +
        `from session_turns inner join sessions on sessions.id = session_turns.session_id where ${clause.text}`,
      clause.params,
    );
    const rows = found.map(
      (row): UsageSource => ({
        sessionId: String(row["sessionId"]),
        inputTokens: Number(row["inputTokens"]),
        outputTokens: Number(row["outputTokens"]),
        costUsd: (row["costUsd"] as string | null) ?? null,
        endedAt: row["endedAt"] === null ? null : Number(row["endedAt"]),
        ownerId: String(row["ownerId"]),
        agentRef: String(row["agentRef"]),
        sessionType: String(row["sessionType"]),
        trigger: String(row["trigger"]),
        source: (row["source"] as string | null) ?? null,
        harness: (row["harness"] as string | null) ?? null,
        labels: decodeJson(String(row["labels"])) as Record<string, string>,
      }),
    );
    const groups = new Map<string | null, UsageSource[]>();
    for (const row of rows) {
      const key = keyOf(row);
      groups.set(key, [...(groups.get(key) ?? []), row]);
    }
    if (options.group === UsageGroup.None && groups.size === 0) {
      groups.set(null, []);
    }
    const out: UsageRow[] = [...groups.entries()].map(([key, members]) => ({
      key,
      sessions: new Set(members.map((member) => member.sessionId)).size,
      turns: members.length,
      inputTokens: members.reduce((total, member) => total + member.inputTokens, 0),
      outputTokens: members.reduce((total, member) => total + member.outputTokens, 0),
      costUsd: members.reduce((total, member) => (member.costUsd === null ? total : decimalAdd(total, member.costUsd)), "0"),
      unpricedTurns: members.filter((member) => member.costUsd === null && member.endedAt !== null).length,
    }));
    return out.sort(
      (a, b) =>
        decimalCompare(b.costUsd, a.costUsd) ||
        (a.key === b.key ? 0 : a.key === null ? -1 : b.key === null ? 1 : a.key < b.key ? -1 : 1),
    );
  }

  async inFlight(sessionId: string): Promise<boolean> {
    return (await this.unit.count(SessionTurnEntity, { sessionId, state: { $in: [...OPEN_TURN_STATES] } })) > 0;
  }

  async onTimelinePage(timelineId: string, options: { readonly afterDepth: number; readonly limit: number }): Promise<{ readonly turns: readonly SessionTurn[]; readonly more: boolean }> {
    const rows = await this.unit.selectRows<SessionTurn>(
      SessionTurnEntity,
      `select t.* from session_timeline_turns m join session_turns t on t.id = m.turn_id
        where m.timeline_id = ? and m.depth > ? order by m.depth asc limit ?`,
      [timelineId, options.afterDepth, options.limit + 1],
    );
    return { turns: rows.slice(0, options.limit).map((turn) => this.seen(turn)), more: rows.length > options.limit };
  }

  async onTimelineBefore(timelineId: string, options: { readonly beforeDepth: number | null; readonly limit: number }): Promise<{ readonly turns: readonly SessionTurn[]; readonly more: boolean }> {
    const below = options.beforeDepth === null ? "" : " and m.depth < ?";
    const rows = await this.unit.selectRows<SessionTurn>(
      SessionTurnEntity,
      `select t.* from session_timeline_turns m join session_turns t on t.id = m.turn_id
        where m.timeline_id = ?${below} order by m.depth desc limit ?`,
      options.beforeDepth === null ? [timelineId, options.limit + 1] : [timelineId, options.beforeDepth, options.limit + 1],
    );
    return { turns: rows.slice(0, options.limit).reverse().map((turn) => this.seen(turn)), more: rows.length > options.limit };
  }

  async tailOfTimeline(timelineId: string, limit: number): Promise<readonly SessionTurn[]> {
    const turns = await this.unit.selectRows<SessionTurn>(
      SessionTurnEntity,
      `select t.* from session_timeline_turns m join session_turns t on t.id = m.turn_id
        where m.timeline_id = ? order by m.depth desc limit ?`,
      [timelineId, limit],
    );
    return turns.reverse().map((turn) => this.seen(turn));
  }

  async onTimeline(timelineId: string, options: { readonly throughDepth?: number | null } = {}): Promise<readonly SessionTurn[]> {
    const through = options.throughDepth ?? null;
    const turns = await this.unit.selectRows<SessionTurn>(
      SessionTurnEntity,
      `select t.* from session_timeline_turns m join session_turns t on t.id = m.turn_id
        where m.timeline_id = ?${through === null ? "" : " and m.depth <= ?"} order by m.depth asc`,
      through === null ? [timelineId] : [timelineId, through],
    );
    return turns.map((turn) => this.seen(turn));
  }
}
