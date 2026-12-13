import { describe, expect, test } from "bun:test";

import {
  CANCELLABLE_TURN_STATES,
  HELD_TURN_STATES,
  OPEN_TURN_STATES,
  SESSION_TURN_STATES,
  SUSPENDED_TURN_STATES,
  SessionTurnState,
  TERMINAL_TURN_STATES,
  TURN_STATE_WHY,
  TurnStateClass,
  WAITING_TURN_STATES,
  sessionTurnStateClass,
  sessionTurnStateHeld,
  sessionTurnStateSuspended,
  sessionTurnStateTerminal,
  sessionTurnStateWaiting,
} from "@agent-harness/sessions/records/index";
import { OPEN_TURN_STATES as STORAGE_OPEN } from "@agent-harness/storage/orm/mikro/repositories/Support";
import { fresh, seedSession, seedTurn } from "../db/support";

const S = SessionTurnState;

/** state, class, terminal, held, suspended, waiting, cancellable */
const TABLE: readonly (readonly [SessionTurnState, TurnStateClass, boolean, boolean, boolean, boolean, boolean])[] = [
  [S.Pending, TurnStateClass.Queued, false, false, false, false, false],
  [S.Running, TurnStateClass.Running, false, true, false, false, true],
  [S.AwaitingApproval, TurnStateClass.Approval, false, true, false, true, true],
  [S.AwaitingInput, TurnStateClass.Suspended, false, false, true, true, true],
  [S.AwaitingTool, TurnStateClass.Suspended, false, false, true, true, true],
  [S.FinalAnswer, TurnStateClass.Ended, true, false, false, false, false],
  [S.Exhausted, TurnStateClass.Ended, true, false, false, false, false],
  [S.Failed, TurnStateClass.Ended, true, false, false, false, false],
  [S.Canceled, TurnStateClass.Ended, true, false, false, false, false],
  [S.TimedOut, TurnStateClass.Ended, true, false, false, false, false],
];

describe("turn state classes", () => {
  test("the table names every state of the enum, once, with a reason", () => {
    expect(TABLE.map((row) => row[0]).sort()).toEqual([...SESSION_TURN_STATES].sort());
    for (const state of SESSION_TURN_STATES) {
      expect(TURN_STATE_WHY[state].length).toBeGreaterThan(0);
    }
  });

  test.each(TABLE)("%s is %s: terminal %p, held %p, suspended %p, waiting %p, cancellable %p", (state, klass, terminal, held, suspended, waiting, cancellable) => {
    expect(sessionTurnStateClass(state)).toBe(klass);
    expect(sessionTurnStateTerminal(state)).toBe(terminal);
    expect(TERMINAL_TURN_STATES.includes(state)).toBe(terminal);
    expect(OPEN_TURN_STATES.includes(state)).toBe(!terminal);
    expect(sessionTurnStateHeld(state)).toBe(held);
    expect(HELD_TURN_STATES.includes(state)).toBe(held);
    expect(sessionTurnStateSuspended(state)).toBe(suspended);
    expect(SUSPENDED_TURN_STATES.includes(state)).toBe(suspended);
    expect(sessionTurnStateWaiting(state)).toBe(waiting);
    expect(WAITING_TURN_STATES.includes(state)).toBe(waiting);
    expect(CANCELLABLE_TURN_STATES.includes(state)).toBe(cancellable);
  });

  test("storage reads the very set the services read", () => {
    expect(STORAGE_OPEN).toBe(OPEN_TURN_STATES);
  });

  test("the waiting report lists a turn suspended on a parked call, as it lists the other waits", async () => {
    const { uow } = fresh();
    const { session, timeline } = await seedSession(uow);
    const waits = [S.AwaitingApproval, S.AwaitingInput, S.AwaitingTool, S.Running] as const;
    const made = new Map<string, SessionTurnState>();
    for (const [index, state] of waits.entries()) {
      // one open turn per session is the rule: each wait is a session of its own
      const own = index === 0 ? { session, timeline } : await seedSession(uow);
      const turn = await seedTurn(uow, own.session, own.timeline, 0, { state, startedAt: new Date(Date.UTC(2026, 0, 1, 12, index)) });
      made.set(turn.id, state);
    }
    await uow.commit();
    const listed = await uow.turns.waiting({}, { limit: 10, offset: 0 });
    expect(listed.map((turn) => turn.state).sort()).toEqual([S.AwaitingApproval, S.AwaitingInput, S.AwaitingTool].sort());
  });
});
