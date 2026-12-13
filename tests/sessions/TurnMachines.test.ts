import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AiAgentResponse } from "@agent-harness/agent/Response";
import { AiTurnOutcome } from "@agent-harness/agent/records/Outcome";
import { AsyncLock } from "@agent-harness/core/Async";
import { ManualClock } from "@agent-harness/core/Clock";
import { JournalHeartbeat } from "@agent-harness/sessions/JournalHeartbeat";
import type { JournalState } from "@agent-harness/sessions/JournalState";
import {
  REQUEST_STATES,
  RequestEventKind,
  SESSION_STATES,
  SESSION_TURN_STATES,
  SessionMoveKind,
  SessionRequestKind,
  SessionRequestState,
  SessionState,
  SessionTurnState,
  TAKEN_BY,
  TurnEventKind,
  newSessionRequest,
  requestSources,
  requestStep,
  requestTarget,
  sessionSources,
  sessionStep,
  sessionTarget,
  turnSources,
  turnStep,
  turnTarget,
} from "@agent-harness/sessions/records/index";
import type { TurnEvent } from "@agent-harness/sessions/records/index";
import type { ISessionUnitOfWork } from "@agent-harness/sessions/repositories/UnitOfWork";
import { close } from "@agent-harness/sessions/services/TurnClose";
import { recoverStaleTurns } from "@agent-harness/sessions/services/SessionRecovery";
import { createSessionEnv } from "@agent-harness/sessions/services/Support";
import type { TurnEvents } from "@agent-harness/sessions/TurnEvents";
import { START, fileUnit, seedSession, seedTurn, userMessage } from "../db/support";

const S = SessionTurnState;
const T = TurnEventKind;

const EVENTS: readonly TurnEvent[] = [
  { kind: T.Claim },
  { kind: T.HoldApproval },
  { kind: T.ReleaseApproval },
  { kind: T.Suspend, to: S.AwaitingInput },
  { kind: T.Suspend, to: S.AwaitingTool },
  { kind: T.Suspend, to: S.Running },
  { kind: T.Resolve },
  { kind: T.End, to: S.FinalAnswer },
  { kind: T.End, to: S.Exhausted },
  { kind: T.End, to: S.Failed },
  { kind: T.End, to: S.Canceled },
  { kind: T.End, to: S.TimedOut },
  { kind: T.End, to: S.Pending },
  { kind: T.CancelPending },
  { kind: T.CancelWaiting },
];

/** The rule, written out by hand: the states an event starts from and where it ends (what the table must say). */
function expected(event: TurnEvent): { readonly from: readonly SessionTurnState[]; readonly to: SessionTurnState } | null {
  const held = [S.Running, S.AwaitingApproval];
  const waiting: readonly SessionTurnState[] = [S.AwaitingInput, S.AwaitingTool];
  switch (event.kind) {
    case T.Claim:
      return { from: [S.Pending], to: S.Running };
    case T.HoldApproval:
      return { from: [S.Running], to: S.AwaitingApproval };
    case T.ReleaseApproval:
      return { from: [S.AwaitingApproval], to: S.Running };
    case T.Suspend:
      return waiting.includes(event.to) ? { from: held, to: event.to } : null;
    case T.Resolve:
      return { from: waiting, to: S.Pending };
    case T.End:
      return ([S.FinalAnswer, S.Exhausted, S.Failed, S.Canceled, S.TimedOut] as readonly SessionTurnState[]).includes(event.to) ? { from: held, to: event.to } : null;
    case T.CancelPending:
      return { from: [S.Pending], to: S.Canceled };
    case T.CancelWaiting:
      return { from: waiting, to: S.Canceled };
  }
}

describe("turnStep: every state against every event", () => {
  const rows = EVENTS.flatMap((event) => SESSION_TURN_STATES.map((state) => [state, event] as const));
  test.each(rows)("%s, %j", (state, event) => {
    const rule = expected(event);
    const want = rule !== null && rule.from.includes(state) ? rule.to : null;
    expect(turnStep(state, event)).toBe(want);
  });

  test.each(EVENTS.map((event) => [event] as const))("%j: the sources and the target are read off the table", (event) => {
    const rule = expected(event);
    expect([...turnSources(event)].sort()).toEqual([...(rule?.from ?? [])].sort());
    expect(turnTarget(event)).toBe(rule?.to ?? null);
  });

  test("an ended turn never moves", () => {
    for (const state of [S.FinalAnswer, S.Exhausted, S.Failed, S.Canceled, S.TimedOut]) {
      for (const event of EVENTS) {
        expect(turnStep(state, event)).toBeNull();
      }
    }
  });
});

describe("sessionStep and requestStep: every state against every event", () => {
  const sessionRule: Record<SessionMoveKind, readonly [SessionState, SessionState]> = {
    [SessionMoveKind.Suspend]: [SessionState.Active, SessionState.Suspended],
    [SessionMoveKind.Resume]: [SessionState.Suspended, SessionState.Active],
    [SessionMoveKind.Close]: [SessionState.Active, SessionState.Closed],
    [SessionMoveKind.Reopen]: [SessionState.Closed, SessionState.Active],
  };
  const sessionRows = Object.values(SessionMoveKind).flatMap((event) => SESSION_STATES.map((state) => [state, event] as const));
  test.each(sessionRows)("session %s, %s", (state, event) => {
    const [from, to] = sessionRule[event];
    expect(sessionStep(state, event)).toBe(state === from ? to : null);
    expect(sessionSources(event)).toEqual([from]);
    expect(sessionTarget(event)).toBe(to);
  });

  const requestRule: Record<RequestEventKind, SessionRequestState> = {
    [RequestEventKind.Apply]: SessionRequestState.Applied,
    [RequestEventKind.Coalesce]: SessionRequestState.Coalesced,
    [RequestEventKind.Expire]: SessionRequestState.Expired,
    [RequestEventKind.Drop]: SessionRequestState.Dropped,
    [RequestEventKind.Withdraw]: SessionRequestState.Withdrawn,
  };
  const requestRows = Object.values(RequestEventKind).flatMap((event) => REQUEST_STATES.map((state) => [state, event] as const));
  test.each(requestRows)("request %s, %s", (state, event) => {
    expect(requestStep(state, event)).toBe(state === SessionRequestState.Queued ? requestRule[event] : null);
    expect(requestSources(event)).toEqual([SessionRequestState.Queued]);
    expect(requestTarget(event)).toBe(requestRule[event]);
  });
});

/** Two units on one database file, one session per turn: the run's own, and another process's. */
async function world(turns: number) {
  const path = join(mkdtempSync(join(tmpdir(), "w2-machines-")), "units.sqlite");
  const mine = fileUnit(path, true);
  const made: { sessionId: string; turnId: string }[] = [];
  for (let index = 0; index < turns; index += 1) {
    const { session, timeline } = await seedSession(mine, { ownerId: "ann" });
    const beat = new Date(START.getTime() + index * 1000);
    const turn = await seedTurn(mine, session, timeline, 0, { state: S.Running, claimedBy: "w1", startedAt: beat, lastEventAt: beat });
    made.push({ sessionId: session.id, turnId: turn.id });
  }
  await mine.commit();
  const other = fileUnit(path, false);
  return { mine, other, made };
}

type Hook = (target: ISessionUnitOfWork, key: string | symbol) => unknown;

/** `uow` with one member replaced: `hook` answers for it, anything else is the real one. */
function wrapped(uow: ISessionUnitOfWork, hook: Hook): ISessionUnitOfWork {
  return new Proxy(uow, {
    get(target, key) {
      const replaced = hook(target, key);
      if (replaced !== undefined) {
        return replaced;
      }
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/** The turn repository with one method replaced. */
function turnsWith(uow: ISessionUnitOfWork, method: string, replacement: (real: (...args: unknown[]) => Promise<unknown>) => (...args: unknown[]) => Promise<unknown>): Hook {
  return (target, key) =>
    key !== "turns"
      ? undefined
      : new Proxy(target.turns, {
          get(turns, name) {
            const value = Reflect.get(turns, name);
            if (typeof value !== "function") {
              return value;
            }
            const real = value.bind(turns) as (...args: unknown[]) => Promise<unknown>;
            return name === method ? replacement(real) : real;
          },
        });
}

const response = (status: AiTurnOutcome, at: Date): AiAgentResponse =>
  ({
    status,
    exhaustedBy: null,
    cause: null,
    endedAt: at,
    suspension: null,
    spend: { usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 }, steps: 1, toolCalls: 0, elapsedMs: 1, heldMs: 0, costUsd: null },
  }) as unknown as AiAgentResponse;

const quietEvents = { persisted: async () => undefined, flush: async () => undefined, stateChanged: async () => undefined, seq: 0 } as unknown as TurnEvents;

describe("a writer holding a stale copy cannot undo what another committed", () => {
  test("the heartbeat's beat does not reopen a turn a sweeper closed between its read and its write", async () => {
    const { mine, other, made } = await world(1);
    const { turnId, sessionId } = made[0]!;
    const copy = (await mine.turns.get(turnId))!; // what the beat holds: running
    await mine.commit();
    // the beat's read said "running"; another process closed the turn before its write
    const closing = (await other.turns.get(turnId))!;
    expect(await other.turns.move(closing, { kind: T.End, to: S.Failed })).toBe(true);
    await other.commit();
    const beating = wrapped(mine, turnsWith(mine, "liveness", () => async () => ({ state: S.Running, cancelReason: null })));
    const state = { failed: null, hasFailed: false, abandoned: false, lastEventAt: copy.lastEventAt } as unknown as JournalState;
    const heartbeat = new JournalHeartbeat(beating, new AsyncLock(), state, copy, sessionId);
    await heartbeat.pulse(new Date(START.getTime() + 60_000));
    expect((await mine.turns.get(turnId))?.state).toBe(S.Failed);
  });

  test("a stale save does not lose a cancel mark or a close", async () => {
    const { mine, other, made } = await world(1);
    const { turnId } = made[0]!;
    const copy = (await mine.turns.get(turnId))!;
    await mine.commit();
    expect(await other.turns.markCancel(turnId, START, "stop")).toBe(true);
    await other.commit();
    copy.stepsCount = 3;
    await mine.turns.save(copy);
    await mine.commit();
    const stored = (await other.turns.get(turnId))!;
    expect(stored.cancelRequestedAt).not.toBeNull();
    expect(stored.cancelReason).toBe("stop");
    expect(stored.stepsCount).toBe(3);
    expect(await other.turns.move(stored, { kind: T.End, to: S.Canceled })).toBe(true);
    await other.commit();
    copy.durationMs = 9;
    await mine.turns.save(copy);
    await mine.commit();
    expect((await other.turns.get(turnId))?.state).toBe(S.Canceled);
  });

  test("a close that lost to a sweeper writes nothing and leaves the sweeper's word", async () => {
    const { mine, other, made } = await world(1);
    const { turnId, sessionId } = made[0]!;
    // the close checked the state (running), then the sweeper closed the turn, then the close wrote
    const closing = wrapped(
      mine,
      turnsWith(mine, "stateOf", (real) => async (...args) => {
        const seen = await real(...args);
        // read committed, as on PostgreSQL: the run's read does not hold the database against another process's write
        await mine.commit();
        const swept = (await other.turns.get(turnId))!;
        expect(await other.turns.move(swept, { kind: T.End, to: S.Failed })).toBe(true);
        await other.commit();
        return seen;
      }),
    );
    const env = createSessionEnv({ uow: closing, clock: new ManualClock(START) });
    const [turn, next] = await close(env, sessionId, turnId, response(AiTurnOutcome.Completed, START), quietEvents, null);
    expect(next).toBeNull();
    expect(turn.state).toBe(S.Failed);
    await mine.commit();
    expect((await other.turns.get(turnId))?.state).toBe(S.Failed);
  });

  test("a turn that beats while the sweep works is not failed: each turn of the sweep is its own conditional update", async () => {
    const { mine, other, made } = await world(2);
    const second = made[1]!.turnId;
    let first = true;
    const sweeping = wrapped(mine, (target, key) =>
      key !== "commit"
        ? undefined
        : async () => {
            await target.commit();
            if (first) {
              first = false;
              // the sweep closed the first turn; the second beats now, in another process
              expect(await other.turns.touch(second, new Date(START.getTime() + 3_600_000))).toBe(true);
              await other.commit();
            }
          },
    );
    const env = createSessionEnv({ uow: sweeping, clock: new ManualClock(new Date(START.getTime() + 3_600_000)) });
    const swept = await recoverStaleTurns(env, { idleForSeconds: 300 });
    expect(swept.recovered).toEqual([made[0]!.turnId]);
    expect((await other.turns.get(made[0]!.turnId))?.state).toBe(S.Failed);
    expect((await other.turns.get(second))?.state).toBe(S.Running);
  });

  test("a request withdrawn meanwhile is not taken by the heartbeat, and a stale save does not revive it", async () => {
    const { mine, other, made } = await world(1);
    const { sessionId, turnId } = made[0]!;
    const request = newSessionRequest({
      sessionId,
      kind: SessionRequestKind.Steer,
      authorId: "ann",
      seq: 1,
      content: userMessage("m1", "steer"),
    } as never);
    await mine.requests.add(request);
    await mine.commit();
    const copy = (await mine.requests.get(request.id))!;
    await mine.commit();
    const withdrawn = (await other.requests.get(request.id))!;
    expect(await other.requests.move(withdrawn, RequestEventKind.Withdraw)).toBe(true);
    await other.commit();
    copy.options = { ...copy.options, [TAKEN_BY]: turnId };
    expect(await mine.requests.saveWhileQueued(copy)).toBe(false);
    await mine.requests.save(copy);
    await mine.commit();
    const stored = (await other.requests.get(request.id))!;
    expect(stored.state).toBe(SessionRequestState.Withdrawn);
    await other.commit();
    expect(await other.requests.move(stored, RequestEventKind.Apply)).toBe(false);
  });

  test("a stale session copy saved late does not reopen a closed session", async () => {
    const { mine, other, made } = await world(1);
    const { sessionId } = made[0]!;
    const copy = (await mine.sessions.get(sessionId))!;
    await mine.commit();
    const live = (await other.sessions.get(sessionId))!;
    expect(await other.sessions.move(live, SessionMoveKind.Close)).toBe(true);
    await other.commit();
    copy.title = "renamed";
    await mine.sessions.save(copy);
    await mine.commit();
    const stored = (await other.sessions.get(sessionId))!;
    await other.commit();
    expect(stored.state).toBe(SessionState.Closed);
    expect(stored.title).toBe("renamed");
    // a move from a state the session is not in loses
    expect(await mine.sessions.move(copy, SessionMoveKind.Suspend)).toBe(false);
  });
});
