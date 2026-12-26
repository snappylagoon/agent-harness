import { describe, expect, test } from "bun:test";

import { AiSteerDeliveryUncertainty } from "@agent-harness/agent";
import type { AiSteer } from "@agent-harness/agent";
import { AiAgentCommandName } from "@agent-harness/agent/events/Kinds";
import { AiTurnOutcome } from "@agent-harness/agent/records/Outcome";
import { AiBudgetDimension } from "@agent-harness/agent/records/Context";
import type { AiAgentResponse } from "@agent-harness/agent/Response";
import { SessionJournal, newJournalPolicy } from "@agent-harness/sessions/Journal";
import {
  RequestAttemptEventKind,
  RequestAttemptState,
  RequestAttemptUncertainty,
  SessionRequestKind,
  SessionRequestState,
  SessionTurnState,
  TAKEN_BY,
  newSessionRequest,
  reconcileTerminalRequestAttempt,
  requestAttempt,
  requestAttemptStep,
  withRequestAttempt,
} from "@agent-harness/sessions/records/index";
import type { RequestAttempt, SessionRequest } from "@agent-harness/sessions/records/index";
import type { ISessionUnitOfWork } from "@agent-harness/sessions/repositories/UnitOfWork";
import { recoverStaleTurns, timeOutTurn } from "@agent-harness/sessions/services/SessionRecovery";
import { close } from "@agent-harness/sessions/services/TurnClose";
import type { TurnEvents } from "@agent-harness/sessions/TurnEvents";
import { ScriptedGenerator, answer } from "../agent/EngineSupport";
import { START, freshEnv, seedSession, seedTurn, userMessage } from "./ServicesCSupport";

const S = RequestAttemptState;

function attemptOf(
  sessionId: string,
  requestId: string,
  state: RequestAttemptState,
  turnId: string,
  owner: string,
  receipt: string | null = "rcpt-1",
): RequestAttempt {
  const identity = { sessionId, requestId, turnId, attemptId: `attempt-${requestId}`, owner };
  switch (state) {
    case S.None:
      return { state: S.None };
    case S.Reserved:
      return { state: S.Reserved, ...identity };
    case S.Awaiting:
      return { state: S.Awaiting, ...identity, receipt };
    case S.Accepted:
      return { state: S.Accepted, ...identity, receipt };
    case S.Applied:
      return { state: S.Applied, ...identity };
    case S.Uncertain:
      return { state: S.Uncertain, ...identity, cause: RequestAttemptUncertainty.Deadline, receipt };
    case S.Resolved:
      return { state: S.Resolved, ...identity, resolution: "dismissed" };
  }
}

async function addSteer(
  uow: ISessionUnitOfWork,
  sessionId: string,
  seq: number,
  attempt: (requestId: string) => RequestAttempt,
): Promise<SessionRequest> {
  const request = newSessionRequest({
    sessionId,
    seq,
    content: userMessage(`m-${sessionId.slice(0, 8)}-${seq}-${Math.random().toString(36).slice(2)}`, `message ${seq}`),
    authorId: "ann",
    kind: SessionRequestKind.Steer,
    options: {},
  });
  const value = attempt(request.id);
  request.options = withRequestAttempt({ [TAKEN_BY]: value.state === S.None ? "turn-1" : value.turnId }, value);
  await uow.requests.add(request);
  return request;
}

function steerOf(request: SessionRequest): AiSteer {
  return {
    command: AiAgentCommandName.Inject,
    message: request.content,
    reason: null,
    by: request.authorId,
    ref: request.id,
    commandId: null,
    interrupt: true,
  };
}

const response = (status: AiTurnOutcome, at: Date, exhaustedBy: AiBudgetDimension | null = null): AiAgentResponse =>
  ({
    status,
    exhaustedBy,
    cause: null,
    endedAt: at,
    suspension: null,
    spend: {
      usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
      operations: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
      steps: 1,
      toolCalls: 0,
      elapsedMs: 1,
      heldMs: 0,
      costUsd: null,
    },
  }) as unknown as AiAgentResponse;

const quietEvents = { persisted: async () => undefined, flush: async () => undefined, stateChanged: async () => undefined, seq: 0 } as unknown as TurnEvents;

describe("terminal attempt reconciliation: pure rules", () => {
  test.each([
    [S.Reserved, null],
    [S.Awaiting, "rcpt-1"],
    [S.Accepted, "rcpt-1"],
    [S.Applied, null],
  ] as const)("%s becomes uncertain with the terminal cause and preserves its receipt", (state, receipt) => {
    const attempt = attemptOf("s1", "r1", state, "t1", "w1", receipt);
    const request = { state: SessionRequestState.Queued, options: withRequestAttempt({ keep: "yes" }, attempt) };
    const next = reconcileTerminalRequestAttempt(request, RequestAttemptUncertainty.TerminalExit);
    expect(next).toMatchObject({
      state: S.Uncertain,
      cause: RequestAttemptUncertainty.TerminalExit,
      receipt,
      attemptId: "attempt-r1",
      owner: "w1",
    });
  });

  test("committed application is preserved and settled attempts do not move again", () => {
    const applied = attemptOf("s1", "r1", S.Accepted, "t1", "w1", "rcpt-1");
    const committed = reconcileTerminalRequestAttempt(
      { state: SessionRequestState.Applied, options: withRequestAttempt({}, applied) },
      RequestAttemptUncertainty.TerminalExit,
    );
    expect(committed).toMatchObject({ state: S.Applied, attemptId: "attempt-r1" });

    for (const state of [S.Uncertain, S.Resolved]) {
      const attempt = attemptOf("s1", "r1", state, "t1", "w1", "rcpt-2");
      const request = { state: SessionRequestState.Queued, options: withRequestAttempt({}, attempt) };
      expect(reconcileTerminalRequestAttempt(request, RequestAttemptUncertainty.Crash)).toEqual(attempt);
    }
    const none = attemptOf("s1", "r1", S.None, "t1", "w1");
    expect(
      requestAttemptStep(none, {
        kind: RequestAttemptEventKind.Terminate,
        sessionId: "s1",
        requestId: "r1",
        turnId: "t1",
        attemptId: "a1",
        owner: "w1",
        cause: RequestAttemptUncertainty.Deadline,
      }),
    ).toBeNull();
  });
});

describe("terminal attempt reconciliation on close and timeout", () => {
  test("normal close exposes an accepted input as uncertain without replaying or inventing transcript evidence", async () => {
    const { env, uow, session, timeline } = await freshEnv(new ScriptedGenerator(answer("ok")));
    const turn = await seedTurn(uow, session, timeline, 1, {
      state: SessionTurnState.Running,
      claimedBy: "w1",
      startedAt: START,
      lastEventAt: START,
    });
    const request = await addSteer(uow, session.id, 1, (id) => attemptOf(session.id, id, S.Accepted, turn.id, "w1", "rcpt-accepted"));
    await uow.commit();

    const [closed, next] = await close(env, session.id, turn.id, response(AiTurnOutcome.Completed, START), quietEvents, "w1");
    expect(closed.state).toBe(SessionTurnState.FinalAnswer);
    expect(next).toBeNull();
    const stored = (await uow.requests.get(request.id))!;
    expect(stored).toMatchObject({ state: SessionRequestState.Queued, appliedToTurnId: null });
    expect(requestAttempt(stored)).toMatchObject({
      state: S.Uncertain,
      cause: RequestAttemptUncertainty.TerminalExit,
      receipt: "rcpt-accepted",
    });
    expect(await uow.messages.count(turn.id)).toBe(0);
    expect(await uow.turns.current(session.id)).toBeNull();

    const [second] = await close(env, session.id, turn.id, response(AiTurnOutcome.Completed, START), quietEvents, "w1");
    expect(second.state).toBe(SessionTurnState.FinalAnswer);
    const unchanged = (await uow.requests.get(request.id))!;
    expect(requestAttempt(unchanged)).toEqual(requestAttempt(stored));
    expect(await uow.messages.count(turn.id)).toBe(0);
  });

  test("a timed-out close marks a held awaiting attempt deadline and keeps the receipt", async () => {
    const { env, uow, session, timeline } = await freshEnv(new ScriptedGenerator(answer("ok")));
    const turn = await seedTurn(uow, session, timeline, 1, {
      state: SessionTurnState.Running,
      claimedBy: "w1",
      startedAt: START,
      lastEventAt: START,
    });
    const request = await addSteer(uow, session.id, 1, (id) => attemptOf(session.id, id, S.Awaiting, turn.id, "w1", "rcpt-timeout"));
    await uow.commit();

    const [closed] = await close(
      env,
      session.id,
      turn.id,
      response(AiTurnOutcome.Exhausted, START, AiBudgetDimension.Seconds),
      quietEvents,
      "w1",
    );
    expect(closed.state).toBe(SessionTurnState.TimedOut);
    const stored = (await uow.requests.get(request.id))!;
    expect(stored.state).toBe(SessionRequestState.Queued);
    expect(requestAttempt(stored)).toMatchObject({
      state: S.Uncertain,
      cause: RequestAttemptUncertainty.Deadline,
      receipt: "rcpt-timeout",
    });
    expect(await uow.messages.count(turn.id)).toBe(0);
  });

  test("timeOutTurn persists deadline uncertainty for an awaiting attempt and is idempotent", async () => {
    const { env, uow, session, timeline } = await freshEnv(new ScriptedGenerator(answer("ok")));
    const turn = await seedTurn(uow, session, timeline, 1, {
      state: SessionTurnState.Running,
      claimedBy: "w1",
      startedAt: START,
      lastEventAt: START,
    });
    const request = await addSteer(uow, session.id, 1, (id) => attemptOf(session.id, id, S.Awaiting, turn.id, "w1", "rcpt-host-timeout"));
    await uow.commit();

    expect(await timeOutTurn(env, { turnId: turn.id, reason: "ran 3h" })).toBe(true);
    const stored = (await uow.requests.get(request.id))!;
    expect(stored.state).toBe(SessionRequestState.Queued);
    expect(requestAttempt(stored)).toMatchObject({
      state: S.Uncertain,
      cause: RequestAttemptUncertainty.Deadline,
      receipt: "rcpt-host-timeout",
    });
    expect((await uow.turns.get(turn.id))?.state).toBe(SessionTurnState.TimedOut);
    expect(await timeOutTurn(env, { turnId: turn.id, reason: "again" })).toBe(false);
    expect(requestAttempt((await uow.requests.get(request.id))!)).toEqual(requestAttempt(stored));
    expect(await uow.messages.count(turn.id)).toBe(0);
  });

  test("a stale delivery callback cannot move a terminally reconciled attempt", async () => {
    const { env, uow, session, timeline } = await freshEnv(new ScriptedGenerator(answer("ok")));
    const turn = await seedTurn(uow, session, timeline, 1, {
      state: SessionTurnState.Running,
      claimedBy: "w1",
      startedAt: START,
      lastEventAt: START,
    });
    const request = newSessionRequest({
      sessionId: session.id,
      seq: 1,
      content: userMessage("m-stale-callback", "steer"),
      authorId: "ann",
      kind: SessionRequestKind.Steer,
      options: {},
    });
    await uow.requests.add(request);
    await uow.commit();
    const journal = new SessionJournal(uow, session, turn, newJournalPolicy(), { maxBatchEvents: 1 });
    const taken = (await uow.requests.locked(request.id))!;
    taken.options = { ...taken.options, [TAKEN_BY]: turn.id };
    await uow.requests.save(taken);
    await uow.commit();

    const booked = await journal.steerDelivery.reserve(steerOf(request));
    expect(booked).not.toBeNull();
    expect(await booked!.beginWrite("rcpt-callback")).toBe(true);
    expect(await booked!.accept()).toBe(true);

    const [closed] = await close(env, session.id, turn.id, response(AiTurnOutcome.Completed, START), quietEvents, "w1");
    expect(closed.state).toBe(SessionTurnState.FinalAnswer);
    const reconciled = requestAttempt((await uow.requests.get(request.id))!);
    expect(reconciled).toMatchObject({ state: S.Uncertain, cause: RequestAttemptUncertainty.TerminalExit, receipt: "rcpt-callback" });

    expect(await booked!.accept("late")).toBe(false);
    expect(await booked!.release()).toBe(false);
    expect(await booked!.beginWrite()).toBe(false);
    expect(await booked!.uncertain(AiSteerDeliveryUncertainty.AmbiguousWrite)).toBe(false);
    const after = (await uow.requests.get(request.id))!;
    expect(after.state).toBe(SessionRequestState.Queued);
    expect(requestAttempt(after)).toEqual(reconciled);
  });
});

describe("terminal attempt reconciliation on restart", () => {
  test("an already-closed turn is reconciled once while unrelated live and mismatched-owner attempts stay held", async () => {
    const { env, uow, session, timeline } = await freshEnv(new ScriptedGenerator(answer("ok")));
    const closedTurn = await seedTurn(uow, session, timeline, 1, {
      state: SessionTurnState.FinalAnswer,
      claimedBy: "inline",
      startedAt: START,
      endedAt: START,
      lastEventAt: START,
    });
    const accepted = await addSteer(uow, session.id, 1, (id) => attemptOf(session.id, id, S.Accepted, closedTurn.id, "inline", "rcpt-closed"));
    const foreign = await addSteer(uow, session.id, 2, (id) => attemptOf(session.id, id, S.Accepted, closedTurn.id, "other-owner", "rcpt-foreign"));

    const live = await seedSession(uow, { ownerId: "ann" });
    const liveTurn = await seedTurn(uow, live.session, live.timeline, 1, {
      state: SessionTurnState.Running,
      claimedBy: "inline",
      startedAt: START,
      lastEventAt: START,
    });
    const liveRequest = await addSteer(uow, live.session.id, 1, (id) => attemptOf(live.session.id, id, S.Accepted, liveTurn.id, "inline", "rcpt-live"));
    await uow.commit();

    const swept = await recoverStaleTurns(env, { idleForSeconds: 300 });
    expect(swept.recovered).toEqual([]);
    expect(swept.requestAttempts.recovered).toEqual([accepted.id]);

    const stored = (await uow.requests.get(accepted.id))!;
    expect(stored.state).toBe(SessionRequestState.Queued);
    expect(requestAttempt(stored)).toMatchObject({
      state: S.Uncertain,
      cause: RequestAttemptUncertainty.TerminalExit,
      receipt: "rcpt-closed",
    });
    expect(requestAttempt((await uow.requests.get(foreign.id))!)).toMatchObject({ state: S.Accepted, receipt: "rcpt-foreign" });
    expect(requestAttempt((await uow.requests.get(liveRequest.id))!)).toMatchObject({ state: S.Accepted, receipt: "rcpt-live" });
    expect((await uow.turns.get(liveTurn.id))?.state).toBe(SessionTurnState.Running);
    expect(await uow.messages.count(closedTurn.id)).toBe(0);

    const again = await recoverStaleTurns(env, { idleForSeconds: 300 });
    expect(again.requestAttempts.recovered).toEqual([]);
    expect(requestAttempt((await uow.requests.get(accepted.id))!)).toEqual(requestAttempt(stored));
  });

  test("a proven dead owner's awaiting and accepted attempts become uncertain on restart, preserving receipts", async () => {
    const { env, uow, session, timeline } = await freshEnv(new ScriptedGenerator(answer("ok")));
    const turn = await seedTurn(uow, session, timeline, 1, {
      state: SessionTurnState.Failed,
      claimedBy: "dead-worker",
      startedAt: START,
      endedAt: START,
      lastEventAt: START,
    });
    const reserved = await addSteer(uow, session.id, 1, (id) => attemptOf(session.id, id, S.Reserved, turn.id, "dead-worker"));
    const awaiting = await addSteer(uow, session.id, 2, (id) => attemptOf(session.id, id, S.Awaiting, turn.id, "dead-worker", "rcpt-awaiting"));
    const accepted = await addSteer(uow, session.id, 3, (id) => attemptOf(session.id, id, S.Accepted, turn.id, "dead-worker", "rcpt-accepted"));
    await uow.commit();

    const swept = await recoverStaleTurns(env, { idleForSeconds: 300, workerGone: (id) => id === "dead-worker" });
    expect([...swept.requestAttempts.recovered].sort()).toEqual([reserved.id, awaiting.id, accepted.id].sort());
    expect(requestAttempt((await uow.requests.get(reserved.id))!)).toMatchObject({
      state: S.Uncertain,
      cause: RequestAttemptUncertainty.Crash,
      receipt: null,
    });
    expect(requestAttempt((await uow.requests.get(awaiting.id))!)).toMatchObject({
      state: S.Uncertain,
      cause: RequestAttemptUncertainty.Crash,
      receipt: "rcpt-awaiting",
    });
    expect(requestAttempt((await uow.requests.get(accepted.id))!)).toMatchObject({
      state: S.Uncertain,
      cause: RequestAttemptUncertainty.Crash,
      receipt: "rcpt-accepted",
    });
    expect(await uow.messages.count(turn.id)).toBe(0);
  });
});
