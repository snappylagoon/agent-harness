/** The `AcpSession` transition table: one row per (state, event), plus the derived flags. */
import { describe, expect, test } from "bun:test";
import { AcpStopReason } from "../../packages/acp/src";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import {
  AcpEffectKind as E,
  AcpSessionEventKind as K,
  AcpSessionPhase as P,
  canCancel,
  canPrompt,
  reduceAcpSession,
  type AcpSessionEvent,
  type AcpSessionState,
} from "@agent-harness/harnesses";

const starting: AcpSessionState = { phase: P.Starting };
const initialized: AcpSessionState = { phase: P.Initialized };
const authenticated: AcpSessionState = { phase: P.Authenticated };
const idle: AcpSessionState = { phase: P.Idle, sessionId: "s1" };
const prompting: AcpSessionState = { phase: P.Prompting, sessionId: "s1", turnId: "t2", cancelRequested: false };
const cancelling: AcpSessionState = { ...prompting, cancelRequested: true } as AcpSessionState;
const closing: AcpSessionState = { phase: P.Closing, reason: "bye" };
const closed: AcpSessionState = { phase: P.Closed, reason: "gone", code: null };

const exit: AcpSessionEvent = { kind: K.ProcessExit, reason: "exited" };

const rows: Array<[string, AcpSessionState, AcpSessionEvent, P, E]> = [
  ["initialize ok", starting, { kind: K.InitializeOk }, P.Initialized, E.None],
  ["authenticate ok", initialized, { kind: K.AuthenticateOk }, P.Authenticated, E.None],
  ["session ready", authenticated, { kind: K.SessionReady, sessionId: "s1" }, P.Idle, E.None],
  ["turn start", idle, { kind: K.TurnStart, turnId: "t2" }, P.Prompting, E.None],
  ["update of this turn", prompting, { kind: K.Update, turnId: "t2" }, P.Prompting, E.EmitUpdate],
  ["update of an older turn is dropped", prompting, { kind: K.Update, turnId: "t1" }, P.Prompting, E.Dropped],
  ["update while idle is dropped", idle, { kind: K.Update, turnId: "t2" }, P.Idle, E.Dropped],
  ["update after closed is dropped", closed, { kind: K.Update, turnId: "t2" }, P.Closed, E.Dropped],
  ["permission request of this turn", prompting, { kind: K.PermissionRequest, turnId: "t2" }, P.Prompting, E.AskPermission],
  ["permission request while idle is rejected", idle, { kind: K.PermissionRequest, turnId: "t2" }, P.Idle, E.RejectPermission],
  ["end turn", prompting, { kind: K.StopReason, turnId: "t2", stopReason: AcpStopReason.EndTurn }, P.Idle, E.TurnEnded],
  ["stop reason of an older turn is dropped", prompting, { kind: K.StopReason, turnId: "t1", stopReason: AcpStopReason.EndTurn }, P.Prompting, E.Dropped],
  ["cancel requested", prompting, { kind: K.CancelRequested, turnId: "t2" }, P.Prompting, E.SendCancel],
  ["second cancel is dropped", cancelling, { kind: K.CancelRequested, turnId: "t2" }, P.Prompting, E.Dropped],
  ["cancel confirmed", cancelling, { kind: K.CancelConfirmed, turnId: "t2" }, P.Idle, E.TurnEnded],
  ["cancel timeout", cancelling, { kind: K.CancelTimeout, turnId: "t2" }, P.Closing, E.KillProcess],
  ["cancel timeout without a cancel is dropped", prompting, { kind: K.CancelTimeout, turnId: "t2" }, P.Prompting, E.Dropped],
  ["cancel timeout after confirm is dropped", idle, { kind: K.CancelTimeout, turnId: "t2" }, P.Idle, E.Dropped],
  ["authenticate refused", initialized, { kind: K.AuthenticateRefused, message: "no login" }, P.Closed, E.KillProcess],
  ["close requested while idle", idle, { kind: K.CloseRequested, reason: "stop" }, P.Closing, E.KillProcess],
  ["exit while starting", starting, exit, P.Closed, E.None],
  ["exit while initialized", initialized, exit, P.Closed, E.None],
  ["exit while authenticated", authenticated, exit, P.Closed, E.None],
  ["exit while idle", idle, exit, P.Closed, E.None],
  ["exit while prompting loses the turn", prompting, exit, P.Closed, E.TurnLost],
  ["exit while cancelling loses the turn", cancelling, exit, P.Closed, E.TurnLost],
  ["exit while closing", closing, exit, P.Closed, E.None],
  ["exit after closed is dropped", closed, exit, P.Closed, E.Dropped],
  ["prompt before ready is ignored", authenticated, { kind: K.TurnStart, turnId: "t1" }, P.Authenticated, E.Dropped],
];

describe("AcpSession reducer", () => {
  test.each(rows)("%s", (_name, state, event, phase, effect) => {
    const step = reduceAcpSession(state, event);
    expect(step.state.phase).toBe(phase);
    expect(step.effect.kind).toBe(effect);
  });

  test("a dropped event leaves the state object unchanged", () => {
    expect(reduceAcpSession(prompting, { kind: K.Update, turnId: "t1" }).state).toBe(prompting);
  });

  test("authenticate refused closes with the sign-in code", () => {
    const { state } = reduceAcpSession(initialized, { kind: K.AuthenticateRefused, message: "no login" });
    expect(state).toEqual({ phase: P.Closed, reason: "no login", code: AiErrorCode.AuthRequired });
  });

  test("a closing session keeps its reason when the process exits", () => {
    expect(reduceAcpSession(closing, exit).state).toEqual({ phase: P.Closed, reason: "bye", code: null });
  });

  test.each([
    ["idle", idle, true, false],
    ["prompting", prompting, false, true],
    ["cancelling", cancelling, false, false],
    ["closed", closed, false, false],
  ])("derived flags in %s", (_n, state, prompt, cancel) => {
    expect([canPrompt(state), canCancel(state)]).toEqual([prompt, cancel]);
  });
});
