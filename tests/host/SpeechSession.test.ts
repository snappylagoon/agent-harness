import { describe, expect, test } from "bun:test";

import { SessionEventKind, SessionPhase, idleSession, isBusy, reduceSession } from "@agent-harness/host/speech/SessionState";
import type { SessionEvent, SessionState } from "@agent-harness/host/speech/SessionState";

// The session machine: every phase against every event. `busy` (a Start while a session is open) leaves the state as it is.

const S = SessionPhase;
const K = SessionEventKind;
const listening: SessionState = { phase: S.Listening, sessionId: "a", run: 1 };
const stopping: SessionState = { phase: S.Stopping, sessionId: "a", run: 1 };
const errored: SessionState = { phase: S.Error, sessionId: "a", run: 1, code: "c" };

const EVENTS: Record<string, SessionEvent> = {
  start: { kind: K.Start, sessionId: "b", run: 2 },
  stop: { kind: K.Stop, sessionId: "a" },
  cancel: { kind: K.Cancel, sessionId: "a" },
  fail: { kind: K.Fail, sessionId: "a", code: "c" },
  done: { kind: K.Done, sessionId: "a" },
  clear: { kind: K.Clear, sessionId: "a" },
};

// phase -> expected phase after each event, in the order of EVENTS
const TABLE: ReadonlyArray<{ from: SessionState; after: readonly SessionState["phase"][] }> = [
  { from: idleSession, after: [S.Listening, S.Idle, S.Idle, S.Idle, S.Idle, S.Idle] },
  { from: listening, after: [S.Listening, S.Stopping, S.Idle, S.Error, S.Listening, S.Listening] },
  { from: stopping, after: [S.Stopping, S.Stopping, S.Idle, S.Error, S.Idle, S.Stopping] },
  { from: errored, after: [S.Listening, S.Error, S.Error, S.Error, S.Error, S.Idle] },
];

describe("session reducer", () => {
  test.each(TABLE.flatMap(({ from, after }) => Object.entries(EVENTS).map(([name, event], index) => ({ name: `${from.phase} + ${name}`, from, event, phase: after[index]! }))))("$name", ({ from, event, phase }) => {
    expect(reduceSession(from, event).phase).toBe(phase);
  });

  test.each([listening, stopping, errored])("an event of another session is stale in $phase", (from) => {
    expect(reduceSession(from, { kind: K.Cancel, sessionId: "other" })).toBe(from);
    expect(reduceSession(from, { kind: K.Fail, sessionId: "other", code: "c" })).toBe(from);
  });

  test("a start keeps the run; a fail keeps the code", () => {
    expect(reduceSession(idleSession, EVENTS["start"]!)).toEqual({ phase: S.Listening, sessionId: "b", run: 2 });
    expect(reduceSession(listening, EVENTS["fail"]!)).toEqual({ phase: S.Error, sessionId: "a", run: 1, code: "c" });
  });

  test.each([
    { state: idleSession, busy: false },
    { state: listening, busy: true },
    { state: stopping, busy: true },
    { state: errored, busy: false },
  ])("isBusy of $state.phase is $busy", ({ state, busy }) => {
    expect(isBusy(state)).toBe(busy);
  });
});
