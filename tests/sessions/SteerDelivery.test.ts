import { describe, expect, test } from "bun:test";

import { AiAgent } from "@agent-harness/agent/Agent";
import { AiSteerDeliveryUncertainty } from "@agent-harness/agent";
import type { AiSteer, IAiHarnessServices, IAiSteerDelivery } from "@agent-harness/agent";
import { aiHarnessCapabilities } from "@agent-harness/agent/harness/Port";
import type { IAiHarness } from "@agent-harness/agent/harness/Port";
import { AiAgentCommandName, AiBoundary, AiControlAppliedEvent } from "@agent-harness/agent/events/Kinds";
import { SessionJournal, newJournalPolicy } from "@agent-harness/sessions/Journal";
import {
  REQUEST_ATTEMPT,
  RequestAttemptState,
  RequestAttemptUncertainty,
  RequestEventKind,
  SessionMoveKind,
  SessionRequestKind,
  SessionRequestState,
  SessionTurnState,
  TAKEN_BY,
  TurnEventKind,
  newSessionRequest,
  requestAttempt,
  requestHasUnresolvedAttempt,
  withRequestAttempt,
} from "@agent-harness/sessions/records/index";
import type { SessionRequest } from "@agent-harness/sessions/records/index";
import type { ISessionUnitOfWork } from "@agent-harness/sessions/repositories/UnitOfWork";
import { ScriptedGenerator, answer } from "../agent/EngineSupport";
import { executeTurn, startTurn } from "@agent-harness/sessions/services/SessionTurns";
import { START, ann, freshEnv, seedSession, seedTurn, twoProcesses, userMessage } from "./ServicesCSupport";

const S = RequestAttemptState;
let eventSeq = 0;

type RequestOptions = {
  readonly kind?: SessionRequestKind;
  readonly takenBy?: string | null;
  readonly options?: (requestId: string) => Record<string, unknown>;
};

async function addRequest(uow: ISessionUnitOfWork, sessionId: string, seq: number, init: RequestOptions = {}): Promise<SessionRequest> {
  const request = newSessionRequest({
    sessionId,
    seq,
    content: userMessage(`m-${sessionId.slice(0, 8)}-${seq}-${Math.random().toString(36).slice(2)}`, `message ${seq}`),
    authorId: "ann",
    kind: init.kind ?? SessionRequestKind.Steer,
    options: {},
  });
  if (init.options !== undefined) {
    request.options = init.options(request.id);
  }
  if (init.takenBy !== undefined && init.takenBy !== null) {
    request.options = { ...request.options, [TAKEN_BY]: init.takenBy };
  }
  await uow.requests.add(request);
  return request;
}

function steerOf(request: SessionRequest, command = AiAgentCommandName.Inject): AiSteer {
  return {
    command,
    message: request.content,
    reason: null,
    by: request.authorId,
    ref: request.id,
    commandId: null,
    interrupt: true,
  };
}

async function world(steerCount = 1) {
  const { running, other, session, timeline } = await twoProcesses(new ScriptedGenerator(answer("ok")));
  const turn = await seedTurn(running.uow, session, timeline, 1, {
    state: SessionTurnState.Running,
    claimedBy: "w1",
    startedAt: START,
    lastEventAt: START,
  });
  const requests: SessionRequest[] = [];
  for (let index = 0; index < steerCount; index += 1) {
    requests.push(await addRequest(running.uow, session.id, index + 1, { takenBy: turn.id }));
  }
  await running.uow.commit();
  const journal = new SessionJournal(running.uow, session, turn, newJournalPolicy(), { maxBatchEvents: 1 });
  return { running, other, session, timeline, turn, requests, journal, delivery: journal.steerDelivery };
}

async function readOther(uow: ISessionUnitOfWork, requestId: string): Promise<SessionRequest | null> {
  const found = await uow.requests.get(requestId);
  await uow.commit();
  return found;
}

async function localWorld(steerCount = 1) {
  const { env, uow, session, timeline } = await freshEnv(new ScriptedGenerator(answer("ok")));
  const turn = await seedTurn(uow, session, timeline, 1, {
    state: SessionTurnState.Running,
    claimedBy: "w1",
    startedAt: START,
    lastEventAt: START,
  });
  const requests: SessionRequest[] = [];
  for (let index = 0; index < steerCount; index += 1) {
    requests.push(await addRequest(uow, session.id, index + 1, { takenBy: turn.id }));
  }
  await uow.commit();
  const journal = new SessionJournal(uow, session, turn, newJournalPolicy(), { maxBatchEvents: 1 });
  return { env, uow, session, timeline, turn, requests, journal, delivery: journal.steerDelivery };
}

async function emitApplied(journal: SessionJournal, turnId: string, requestId: string, at: Date) {
  eventSeq += 1;
  await journal.commit(
    AiControlAppliedEvent.schema.parse({
      id: `evt-${eventSeq}`,
      agentId: "agent",
      turnId,
      seq: eventSeq,
      at,
      commandId: `cmd-${eventSeq}`,
      command: AiAgentCommandName.Inject,
      atBoundary: AiBoundary.BeforeModel,
      by: "ann",
      ref: requestId,
    }),
  );
  await journal.flush();
}

describe("journal steer delivery: reserve before dispatch", () => {
  test("reservation commits before dispatch, one send runs at a time, and ordered steerApplied applies once", async () => {
    const w = await world(2);
    const [first, second] = w.requests as [SessionRequest, SessionRequest];
    const booked = await w.delivery.reserve(steerOf(first));
    expect(booked).not.toBeNull();
    expect([booked!.requestId, booked!.turnId, booked!.owner]).toEqual([first.id, w.turn.id, "w1"]);
    const stored = (await readOther(w.other.uow, first.id))!;
    expect(requestAttempt(stored)).toMatchObject({
      state: S.Reserved,
      sessionId: w.session.id,
      requestId: first.id,
      turnId: w.turn.id,
      owner: "w1",
      attemptId: booked!.attemptId,
    });

    // The lease is free once reserve returns: another process can write right away.
    const sessionCopy = (await w.other.uow.sessions.get(w.session.id))!;
    sessionCopy.title = "after reserve";
    await w.other.uow.sessions.save(sessionCopy);
    await w.other.uow.commit();

    expect(await w.delivery.reserve(steerOf(second))).toBeNull();
    expect(await booked!.beginWrite("rcpt-1")).toBe(true);
    expect(await booked!.beginWrite()).toBe(false);
    expect(requestAttempt((await readOther(w.other.uow, first.id))!)).toMatchObject({ state: S.Awaiting, receipt: "rcpt-1" });

    // Not accepted yet: ordered application must not move the request.
    await emitApplied(w.journal, w.turn.id, first.id, new Date(START.getTime() + 500));
    expect((await readOther(w.other.uow, first.id))!.state).toBe(SessionRequestState.Queued);

    expect(await booked!.accept()).toBe(true);
    expect(requestAttempt((await readOther(w.other.uow, first.id))!)).toMatchObject({ state: S.Accepted, receipt: "rcpt-1" });
    expect(await booked!.accept()).toBe(false);
    expect(await booked!.release()).toBe(false);
    expect(await booked!.uncertain(AiSteerDeliveryUncertainty.Deadline)).toBe(false);
    expect(await w.delivery.reserve(steerOf(second))).toBeNull();

    const firstAt = new Date(START.getTime() + 1000);
    await emitApplied(w.journal, w.turn.id, first.id, firstAt);
    const applied = (await readOther(w.other.uow, first.id))!;
    expect(applied).toMatchObject({ state: SessionRequestState.Applied, appliedToTurnId: w.turn.id });
    expect(applied.appliedAt?.getTime()).toBe(firstAt.getTime());
    expect(requestAttempt(applied)).toMatchObject({ state: S.Applied, attemptId: booked!.attemptId });

    await emitApplied(w.journal, w.turn.id, first.id, new Date(START.getTime() + 2000));
    const still = (await readOther(w.other.uow, first.id))!;
    expect(still.appliedAt?.getTime()).toBe(firstAt.getTime());
    expect(requestAttempt(still).state).toBe(S.Applied);

    const next = await w.delivery.reserve(steerOf(second));
    expect(next).not.toBeNull();
  });

  test("release returns proven-unused input to the queue and a fresh attempt gets a newer id", async () => {
    const w = await world(1);
    const [first] = w.requests as [SessionRequest];
    const booked = (await w.delivery.reserve(steerOf(first)))!;
    expect(await booked.uncertain("nonsense" as AiSteerDeliveryUncertainty)).toBe(false);
    expect(await booked.release()).toBe(true);
    const released = (await readOther(w.other.uow, first.id))!;
    expect(released.state).toBe(SessionRequestState.Queued);
    expect(released.options[REQUEST_ATTEMPT]).toBeUndefined();
    expect(requestHasUnresolvedAttempt(released)).toBe(false);
    expect(await booked.beginWrite()).toBe(false);
    expect(await booked.accept()).toBe(false);
    expect(await booked.uncertain(AiSteerDeliveryUncertainty.AmbiguousWrite)).toBe(false);

    const again = (await w.delivery.reserve(steerOf(first)))!;
    expect(again.attemptId).not.toBe(booked.attemptId);
    expect(await booked.accept()).toBe(false);
    expect(await again.beginWrite()).toBe(true);
    expect(await again.release()).toBe(true);
    expect(requestAttempt((await readOther(w.other.uow, first.id))!)).toEqual({ state: S.None });
  });

  test("uncertain persists cause and receipt, refuses later transitions, and holds the next send", async () => {
    const w = await world(2);
    const [first, second] = w.requests as [SessionRequest, SessionRequest];
    const booked = (await w.delivery.reserve(steerOf(first)))!;
    expect(await booked.beginWrite("rcpt-x")).toBe(true);
    expect(await booked.uncertain(AiSteerDeliveryUncertainty.AmbiguousWrite)).toBe(true);
    const stored = (await readOther(w.other.uow, first.id))!;
    expect(stored.state).toBe(SessionRequestState.Queued);
    expect(requestAttempt(stored)).toMatchObject({
      state: S.Uncertain,
      cause: RequestAttemptUncertainty.AmbiguousWrite,
      receipt: "rcpt-x",
      attemptId: booked.attemptId,
    });
    expect(await booked.accept()).toBe(false);
    expect(await booked.release()).toBe(false);
    expect(await booked.beginWrite()).toBe(false);
    expect(await booked.uncertain(AiSteerDeliveryUncertainty.Deadline)).toBe(false);
    expect(await w.delivery.reserve(steerOf(second))).toBeNull();
  });

  test("an uncertain reservation from the reserved state has no receipt", async () => {
    const w = await world(1);
    const [first] = w.requests as [SessionRequest];
    const booked = (await w.delivery.reserve(steerOf(first)))!;
    expect(await booked.uncertain(AiSteerDeliveryUncertainty.TerminalExit)).toBe(true);
    expect(requestAttempt((await readOther(w.other.uow, first.id))!)).toMatchObject({
      state: S.Uncertain,
      cause: RequestAttemptUncertainty.TerminalExit,
      receipt: null,
    });
  });
});

describe("journal steer delivery: reservation guards", () => {
  test.each([
    ["wrong turn owner", async () => {
      const w = await localWorld(1);
      const [first] = w.requests as [SessionRequest];
      const request = (await w.uow.requests.locked(first.id))!;
      request.options = { ...request.options, [TAKEN_BY]: "other-turn" };
      await w.uow.requests.save(request);
      await w.uow.commit();
      return w;
    }],
    ["a message, not a steer", async () => {
      const { uow, session, timeline } = await freshEnv(new ScriptedGenerator(answer("ok")));
      const turn = await seedTurn(uow, session, timeline, 1, { state: SessionTurnState.Running, claimedBy: "w1", startedAt: START, lastEventAt: START });
      const request = await addRequest(uow, session.id, 1, { kind: SessionRequestKind.Message, takenBy: turn.id });
      await uow.commit();
      const journal = new SessionJournal(uow, session, turn, newJournalPolicy());
      return { uow, session, turn, journal, delivery: journal.steerDelivery, requests: [request] };
    }],
    ["a request not queued any more", async () => {
      const w = await localWorld(1);
      const [first] = w.requests as [SessionRequest];
      await w.uow.requests.move(first, RequestEventKind.Drop);
      await w.uow.commit();
      return w;
    }],
    ["the turn was canceled", async () => {
      const w = await localWorld(1);
      await w.uow.turns.markCancel(w.turn.id, START, "stop");
      await w.uow.commit();
      return w;
    }],
    ["the turn ended", async () => {
      const w = await localWorld(1);
      expect(await w.uow.turns.move(w.turn, { kind: TurnEventKind.End, to: SessionTurnState.Canceled })).toBe(true);
      await w.uow.commit();
      return w;
    }],
    ["the turn owner changed", async () => {
      const w = await localWorld(1);
      const turn = (await w.uow.turns.get(w.turn.id))!;
      turn.claimedBy = "w2";
      await w.uow.turns.save(turn);
      await w.uow.commit();
      return w;
    }],
    ["the session closed", async () => {
      const w = await localWorld(1);
      expect(await w.uow.sessions.move(w.session, SessionMoveKind.Close)).toBe(true);
      await w.uow.commit();
      return w;
    }],
  ])("reserve refuses %s without reserving anything", async (_name, prepare) => {
    const w = await prepare();
    const first = w.requests[0]!;
    expect(await w.delivery.reserve(steerOf(first))).toBeNull();
    expect((await w.uow.requests.get(first.id))!.options[REQUEST_ATTEMPT]).toBeUndefined();
  });

  test("reserve refuses another session's request, a non-head steer and a second send while one is outstanding", async () => {
    const w = await localWorld(2);
    const [first, second] = w.requests as [SessionRequest, SessionRequest];
    expect(await w.delivery.reserve(steerOf(second))).toBeNull();
    const outer = await seedSession(w.uow, { ownerId: "ann" });
    const foreign = await addRequest(w.uow, outer.session.id, 1, { takenBy: w.turn.id });
    await w.uow.commit();
    expect(await w.delivery.reserve(steerOf(foreign))).toBeNull();

    const booked = await w.delivery.reserve(steerOf(first));
    expect(booked).not.toBeNull();
    expect(await w.delivery.reserve(steerOf(second))).toBeNull();
  });

  test("an outstanding attempt on another queued request of the turn blocks a steer", async () => {
    const w = await localWorld(1);
    const [first] = w.requests as [SessionRequest];
    await addRequest(w.uow, w.session.id, 2, {
      kind: SessionRequestKind.Message,
      takenBy: w.turn.id,
      options: (id) => withRequestAttempt({ [TAKEN_BY]: w.turn.id }, { state: S.Reserved, sessionId: w.session.id, requestId: id, turnId: w.turn.id, attemptId: "blocker", owner: "w1" }),
    });
    await w.uow.commit();
    expect(await w.delivery.reserve(steerOf(first))).toBeNull();
  });

  test("invalid metadata fails closed on its own request without blocking an unrelated reservation", async () => {
    const w = await localWorld(2);
    const [first] = w.requests as [SessionRequest];
    await addRequest(w.uow, w.session.id, 3, { kind: SessionRequestKind.Message, options: () => ({ [REQUEST_ATTEMPT]: "broken" }) });
    await addRequest(w.uow, w.session.id, 4, { kind: SessionRequestKind.Message, options: () => ({ [REQUEST_ATTEMPT]: "broken" }) });
    await w.uow.commit();
    expect(await w.delivery.reserve(steerOf(first))).not.toBeNull();
  });
});

describe("journal steer delivery: revalidation before write and accepted ordering", () => {
  const broken = [
    ["turn canceled", async (w: Awaited<ReturnType<typeof localWorld>>) => {
      await w.uow.turns.markCancel(w.turn.id, START, "stop");
    }],
    ["turn ended", async (w: Awaited<ReturnType<typeof localWorld>>) => {
      expect(await w.uow.turns.move(w.turn, { kind: TurnEventKind.End, to: SessionTurnState.Canceled })).toBe(true);
    }],
    ["owner changed", async (w: Awaited<ReturnType<typeof localWorld>>) => {
      const turn = (await w.uow.turns.get(w.turn.id))!;
      turn.claimedBy = "w2";
      await w.uow.turns.save(turn);
    }],
    ["session closed", async (w: Awaited<ReturnType<typeof localWorld>>) => {
      expect(await w.uow.sessions.move(w.session, SessionMoveKind.Close)).toBe(true);
    }],
    ["request no longer taken by this turn", async (w: Awaited<ReturnType<typeof localWorld>>) => {
      const [first] = w.requests as [SessionRequest];
      const request = (await w.uow.requests.locked(first.id))!;
      request.options = { ...request.options, [TAKEN_BY]: "other-turn" };
      await w.uow.requests.save(request);
    }],
    ["request left the queue", async (w: Awaited<ReturnType<typeof localWorld>>) => {
      const [first] = w.requests as [SessionRequest];
      const current = (await w.uow.requests.locked(first.id))!;
      await w.uow.requests.move(current, RequestEventKind.Drop);
    }],
  ] as const;
  test.each(broken)("beginWrite refuses when %s and leaves the attempt reserved", async (name, breakWorld) => {
    const w = await localWorld(1);
    const [first] = w.requests as [SessionRequest];
    const booked = (await w.delivery.reserve(steerOf(first)))!;
    await breakWorld(w);
    await w.uow.commit();
    expect(await booked.beginWrite()).toBe(false);
    const after = (await w.uow.requests.get(first.id))!;
    expect(after.state).toBe(name === "request left the queue" ? SessionRequestState.Dropped : SessionRequestState.Queued);
    expect(requestAttempt(after).state).toBe(S.Reserved);
  });

  test("accept refused after the turn closed leaves the attempt awaiting so terminal uncertainty can be recorded", async () => {
    const w = await localWorld(1);
    const [first] = w.requests as [SessionRequest];
    const booked = (await w.delivery.reserve(steerOf(first)))!;
    expect(await booked.beginWrite()).toBe(true);
    await w.uow.turns.markCancel(w.turn.id, START, "stop");
    await w.uow.commit();
    expect(await booked.accept()).toBe(false);
    expect(requestAttempt((await w.uow.requests.get(first.id))!)).toMatchObject({ state: S.Awaiting });
    expect(await booked.uncertain(AiSteerDeliveryUncertainty.TerminalExit)).toBe(true);
    expect(requestAttempt((await w.uow.requests.get(first.id))!)).toMatchObject({ state: S.Uncertain, cause: RequestAttemptUncertainty.TerminalExit });
  });

  test("steerApplied ignores a stale accepted attempt and applies native steers as before", async () => {
    const stale = await localWorld(1);
    const [first] = stale.requests as [SessionRequest];
    const booked = (await stale.delivery.reserve(steerOf(first)))!;
    expect(await booked.beginWrite()).toBe(true);
    expect(await booked.accept()).toBe(true);
    const request = (await stale.uow.requests.locked(first.id))!;
    request.options = withRequestAttempt(request.options, {
      state: S.Accepted,
      sessionId: stale.session.id,
      requestId: first.id,
      turnId: "another-turn",
      attemptId: booked.attemptId,
      owner: "w1",
      receipt: null,
    });
    await stale.uow.requests.save(request);
    await stale.uow.commit();
    await emitApplied(stale.journal, stale.turn.id, first.id, START);
    expect((await stale.uow.requests.get(first.id))!.state).toBe(SessionRequestState.Queued);

    const native = await localWorld(1);
    const [plain] = native.requests as [SessionRequest];
    await emitApplied(native.journal, native.turn.id, plain.id, START);
    const applied = (await native.uow.requests.get(plain.id))!;
    expect(applied).toMatchObject({ state: SessionRequestState.Applied, appliedToTurnId: native.turn.id });
    expect(requestAttempt(applied)).toEqual({ state: S.None });
    const appliedAt = applied.appliedAt?.getTime();
    await emitApplied(native.journal, native.turn.id, plain.id, new Date(START.getTime() + 5000));
    expect((await native.uow.requests.get(plain.id))!.appliedAt?.getTime()).toBe(appliedAt);
  });
});

describe("shared harness service wiring", () => {
  test("an agent request carries the journal delivery service to the harness step", async () => {
    const marker: IAiSteerDelivery = { reserve: async () => null };
    let seen: IAiSteerDelivery | null | undefined = undefined;
    const harness: IAiHarness = {
      name: "cli",
      capabilities: aiHarnessCapabilities(),
      run: async (context, step) => {
        const services: IAiHarnessServices = step;
        seen = services.steerDelivery;
        return {
          context,
          status: "completed",
          edge: "cli.completed",
          error: null,
          exhaustedBy: null,
          reason: null,
          cause: null,
          suspension: null,
        };
      },
    };
    const agent = new AiAgent("a", { model: "test:m", client: new ScriptedGenerator(answer("never")), harness });
    const response = await agent.request("hi", { steerDelivery: marker });
    expect(response.status).toBe("completed");
    expect(seen as IAiSteerDelivery | null | undefined).toBe(marker);
  });

  test("a session turn wires the journal delivery service into the agent's harness step", async () => {
    let seen: IAiSteerDelivery | null | undefined = undefined;
    const harness: IAiHarness = {
      name: "cli",
      capabilities: aiHarnessCapabilities(),
      run: async (context, step) => {
        const services: IAiHarnessServices = step;
        seen = services.steerDelivery;
        return {
          context,
          status: "completed",
          edge: "cli.completed",
          error: null,
          exhaustedBy: null,
          reason: null,
          cause: null,
          suspension: null,
        };
      },
    };
    const { env, uow, session } = await freshEnv(new ScriptedGenerator(answer("ok")));
    const custom: typeof env = {
      ...env,
      agents: {
        agentFor: async (_session, _config, options) =>
          new AiAgent("a", { model: "test:m", client: new ScriptedGenerator(answer("never")), harness, commit: options.commit }),
      },
    };
    const started = await startTurn(custom, { caller: ann, sessionId: session.id, message: "hi" });
    await uow.commit();
    const out = await executeTurn(custom, { turnId: started.turn.id, worker: "w1" });
    expect(out.response.status).toBe("completed");
    expect(seen).toBeTruthy();
  });
});
