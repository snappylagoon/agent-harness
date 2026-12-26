import { describe, expect, test } from "bun:test";

import { AsyncLock } from "@agent-harness/core/Async";
import { JournalHeartbeat } from "@agent-harness/sessions/JournalHeartbeat";
import type { JournalState } from "@agent-harness/sessions/JournalState";
import {
  REQUEST_ATTEMPT,
  RequestAttemptResolution,
  RequestAttemptState,
  RequestAttemptUncertainty,
  SessionRequestKind,
  SessionRequestState,
  SessionTurnState,
  TAKEN_BY,
  newSessionRequest,
  requestAttempt,
  requestHasUnresolvedAttempt,
  withRequestAttempt,
} from "@agent-harness/sessions/records/index";
import type { RequestAttempt } from "@agent-harness/sessions/records/index";
import type { ISessionUnitOfWork } from "@agent-harness/sessions/repositories/UnitOfWork";
import { afterTurnEnded, drainQueue, dropQueue } from "@agent-harness/sessions/services/QueueDrain";
import { expireQueuedRequests, withdrawRequest } from "@agent-harness/sessions/services/SessionQueue";
import { beginQueueEdit, commitQueueEdit, moveQueued, promoteRequest } from "@agent-harness/sessions/services/SessionQueueEdit";
import { recoverRequestAttempts, recoverStaleTurns } from "@agent-harness/sessions/services/SessionRecovery";
import { ScriptedGenerator, answer } from "../agent/EngineSupport";
import { START, ann, freshEnv, seedTurn, twoProcesses, userMessage } from "./ServicesCSupport";

const S = RequestAttemptState;

function attemptOf(sessionId: string, requestId: string, state: RequestAttemptState, owner = "dead-worker", turnId = "turn-1"): RequestAttempt {
  const identity = { sessionId, requestId, turnId, attemptId: `attempt-${requestId}`, owner };
  switch (state) {
    case S.None:
      return { state: S.None };
    case S.Reserved:
      return { state: S.Reserved, ...identity };
    case S.Awaiting:
      return { state: S.Awaiting, ...identity, receipt: "rcpt-1" };
    case S.Accepted:
      return { state: S.Accepted, ...identity, receipt: "rcpt-1" };
    case S.Applied:
      return { state: S.Applied, ...identity };
    case S.Uncertain:
      return { state: S.Uncertain, ...identity, cause: RequestAttemptUncertainty.Deadline, receipt: null };
    case S.Resolved:
      return { state: S.Resolved, ...identity, resolution: RequestAttemptResolution.Dismissed };
  }
}

function attemptOptions(sessionId: string, requestId: string, state: RequestAttemptState, extra: Record<string, unknown> = {}, owner?: string, turnId?: string) {
  return withRequestAttempt({ ...extra }, attemptOf(sessionId, requestId, state, owner, turnId));
}

type RequestInit = {
  readonly kind?: SessionRequestKind;
  readonly expiresAt?: Date;
  readonly options?: (requestId: string) => Record<string, unknown>;
};

async function addRequest(uow: ISessionUnitOfWork, sessionId: string, seq: number, init: RequestInit = {}) {
  const request = newSessionRequest({
    sessionId,
    seq,
    content: userMessage(`m-${sessionId}-${seq}`, `message ${seq}`),
    authorId: "ann",
    ...(init.kind === undefined ? {} : { kind: init.kind }),
    ...(init.expiresAt === undefined ? {} : { expiresAt: init.expiresAt }),
    options: {},
  });
  if (init.options !== undefined) {
    request.options = init.options(request.id);
  }
  await uow.requests.add(request);
  return request;
}

async function runningTurn() {
  const env = await freshEnv(new ScriptedGenerator(answer("ok")));
  const turn = await seedTurn(env.uow, env.session, env.timeline, 1, {
    state: SessionTurnState.Running,
    claimedBy: "w1",
    startedAt: START,
    lastEventAt: START,
  });
  await env.uow.commit();
  return { ...env, turn };
}

describe("queue drain and expiry leave unresolved attempts alone", () => {
  test("an unresolved or invalid attempt is held and does not block the next unattempted request", async () => {
    const { env, uow, session } = await freshEnv(new ScriptedGenerator(answer("ok")));
    const past = new Date(START.getTime() - 1000);
    const held: { readonly id: string; readonly options: Record<string, unknown> }[] = [];
    const states: readonly RequestAttemptState[] = [S.Reserved, S.Awaiting, S.Accepted, S.Uncertain];
    for (const [index, state] of states.entries()) {
      const request = await addRequest(uow, session.id, index + 1, {
        expiresAt: past,
        kind: index === 0 ? SessionRequestKind.Steer : SessionRequestKind.Message,
        options: (id) => attemptOptions(session.id, id, state, { keep: "yes", ...(index === 0 ? { when_idle: "refuse" } : {}) }),
      });
      held.push({ id: request.id, options: { ...request.options } });
    }
    const invalid = await addRequest(uow, session.id, 5, {
      expiresAt: past,
      options: () => ({ keep: "yes", [REQUEST_ATTEMPT]: "broken" }),
    });
    held.push({ id: invalid.id, options: { ...invalid.options } });
    const next = await addRequest(uow, session.id, 6, { expiresAt: new Date(START.getTime() + 60_000) });
    await uow.commit();

    const turn = await afterTurnEnded(env, session.id);
    await uow.commit();

    expect(turn).not.toBeNull();
    expect((await uow.requests.get(next.id))).toMatchObject({ state: SessionRequestState.Applied, appliedToTurnId: turn?.id });
    for (const row of held) {
      const stored = (await uow.requests.get(row.id))!;
      expect(stored.state).toBe(SessionRequestState.Queued);
      expect(stored.options).toEqual(row.options);
      expect(requestHasUnresolvedAttempt(stored)).toBe(true);
    }
  });

  test("unattempted expiry and refusal keep working", async () => {
    const { env, uow, session } = await freshEnv(new ScriptedGenerator(answer("ok")));
    const expired = await addRequest(uow, session.id, 1, { expiresAt: new Date(START.getTime() - 1000) });
    const refused = await addRequest(uow, session.id, 2, {
      kind: SessionRequestKind.Steer,
      options: () => ({ when_idle: "refuse" }),
    });
    await uow.commit();

    expect(await drainQueue(env, session)).toBeNull();
    await uow.commit();

    expect((await uow.requests.get(expired.id))?.state).toBe(SessionRequestState.Expired);
    expect((await uow.requests.get(refused.id))?.state).toBe(SessionRequestState.Dropped);
  });

  test("expireQueuedRequests and dropQueue skip unresolved attempts but take the unattempted ones", async () => {
    const { env, uow, session } = await freshEnv(new ScriptedGenerator(answer("ok")));
    const past = new Date(START.getTime() - 1000);
    const expiredHeld = await addRequest(uow, session.id, 1, {
      expiresAt: past,
      options: (id) => attemptOptions(session.id, id, S.Reserved),
    });
    const expiredPlain = await addRequest(uow, session.id, 2, { expiresAt: past });
    const dropHeld = await addRequest(uow, session.id, 3, {
      options: (id) => attemptOptions(session.id, id, S.Awaiting),
    });
    const dropPlain = await addRequest(uow, session.id, 4);
    await uow.commit();

    expect(await expireQueuedRequests(env)).toEqual({ expired: [expiredPlain.id] });
    expect(await dropQueue(env, session.id, "cleared")).toBe(1);
    await uow.commit();

    expect((await uow.requests.get(expiredHeld.id))?.state).toBe(SessionRequestState.Queued);
    expect((await uow.requests.get(expiredPlain.id))?.state).toBe(SessionRequestState.Expired);
    expect((await uow.requests.get(dropHeld.id))?.state).toBe(SessionRequestState.Queued);
    expect((await uow.requests.get(dropPlain.id))?.state).toBe(SessionRequestState.Dropped);
  });
});

describe("heartbeat selection skips unresolved and invalid attempts", () => {
  test("a held steer is not taken while a normal steer is, and an invalid one does not stop the beat", async () => {
    const { env, turn, session, uow } = await runningTurn();
    const held = await addRequest(uow, session.id, 1, {
      kind: SessionRequestKind.Steer,
      options: (id) => attemptOptions(session.id, id, S.Reserved),
    });
    const invalid = await addRequest(uow, session.id, 2, {
      kind: SessionRequestKind.Steer,
      options: () => ({ [REQUEST_ATTEMPT]: "broken" }),
    });
    const normal = await addRequest(uow, session.id, 3, { kind: SessionRequestKind.Steer });
    await uow.commit();

    const state: JournalState = { failed: null, hasFailed: false, abandoned: false, lastEventAt: START };
    const heartbeat = new JournalHeartbeat(uow, new AsyncLock(), state, turn, session.id);
    const taken: string[] = [];
    const at = new Date(START.getTime() + 1000);
    await heartbeat.pulse(at, { onSteer: (request) => taken.push(request.id) });
    await uow.commit();

    expect(taken).toEqual([normal.id]);
    expect((await uow.requests.get(held.id))?.options[TAKEN_BY]).toBeUndefined();
    expect((await uow.requests.get(invalid.id))?.options).toEqual({ [REQUEST_ATTEMPT]: "broken" });
    expect((await uow.requests.get(normal.id))?.options[TAKEN_BY]).toBe(turn.id);
  });

  test("a held answer is not applied while a normal answer is", async () => {
    const { env, turn, session, uow } = await runningTurn();
    const held = await addRequest(uow, session.id, 1, {
      kind: SessionRequestKind.Answer,
      options: (id) => attemptOptions(session.id, id, S.Awaiting, { turn_id: turn.id, ask_id: "ask-1" }),
    });
    const normal = await addRequest(uow, session.id, 2, {
      kind: SessionRequestKind.Answer,
      options: () => ({ turn_id: turn.id, ask_id: "ask-2" }),
    });
    await uow.commit();

    const state: JournalState = { failed: null, hasFailed: false, abandoned: false, lastEventAt: START };
    const heartbeat = new JournalHeartbeat(uow, new AsyncLock(), state, turn, session.id);
    await heartbeat.pulse(new Date(START.getTime() + 1000), { onAnswer: () => true });
    await uow.commit();

    expect((await uow.requests.get(held.id))?.state).toBe(SessionRequestState.Queued);
    expect((await uow.requests.get(normal.id))).toMatchObject({ state: SessionRequestState.Applied, appliedToTurnId: turn.id });
  });
});

describe("promotion, edit, move and withdrawal refuse unresolved attempts", () => {
  test("promotion refuses held and invalid requests and still promotes an unrelated one", async () => {
    const { env, session, uow } = await runningTurn();
    const held = await addRequest(uow, session.id, 1, {
      options: (id) => attemptOptions(session.id, id, S.Reserved, { keep: "yes" }),
    });
    const invalid = await addRequest(uow, session.id, 2, {
      options: () => ({ [REQUEST_ATTEMPT]: "broken" }),
    });
    const normal = await addRequest(uow, session.id, 3);
    await uow.commit();

    await expect(promoteRequest(env, { caller: ann, sessionId: session.id, requestId: held.id })).rejects.toMatchObject({
      code: "delivery_pending",
    });
    await expect(promoteRequest(env, { caller: ann, sessionId: session.id, requestId: invalid.id })).rejects.toMatchObject({
      code: "delivery_pending",
    });
    expect((await uow.requests.get(held.id))?.kind).toBe(SessionRequestKind.Message);
    expect((await uow.requests.get(held.id))?.options).toEqual(held.options);
    await expect(promoteRequest(env, { caller: ann, sessionId: session.id, requestId: normal.id })).resolves.toMatchObject({
      request: { kind: SessionRequestKind.Steer },
    });
  });

  test("begin and commit of an edit refuse held and invalid requests without touching their text", async () => {
    const { env, session, uow } = await runningTurn();
    const held = await addRequest(uow, session.id, 1, {
      options: (id) => attemptOptions(session.id, id, S.Accepted),
    });
    const invalid = await addRequest(uow, session.id, 2, {
      options: () => ({ [REQUEST_ATTEMPT]: "broken" }),
    });
    const normal = await addRequest(uow, session.id, 3);
    await uow.commit();

    await expect(beginQueueEdit(env, { caller: ann, sessionId: session.id, requestId: held.id })).rejects.toMatchObject({
      code: "delivery_pending",
    });
    await expect(beginQueueEdit(env, { caller: ann, sessionId: session.id, requestId: invalid.id })).rejects.toMatchObject({
      code: "delivery_pending",
    });
    const { leaseId } = await beginQueueEdit(env, { caller: ann, sessionId: session.id, requestId: normal.id });
    await expect(commitQueueEdit(env, { caller: ann, sessionId: session.id, requestId: normal.id, leaseId, message: "edited" })).resolves.toBeTruthy();
  });

  test("a commit refuses a request that gained an unresolved attempt and keeps its old text", async () => {
    const { env, session, uow } = await runningTurn();
    const request = await addRequest(uow, session.id, 1);
    await uow.commit();
    const { leaseId } = await beginQueueEdit(env, { caller: ann, sessionId: session.id, requestId: request.id });
    const stored = (await uow.requests.locked(request.id))!;
    stored.options = withRequestAttempt(stored.options, attemptOf(session.id, stored.id, S.Reserved));
    await uow.requests.save(stored);
    await uow.commit();

    await expect(commitQueueEdit(env, { caller: ann, sessionId: session.id, requestId: request.id, leaseId, message: "changed" })).rejects.toMatchObject({
      code: "delivery_pending",
    });
    await uow.commit();
    const after = (await uow.requests.get(request.id))!;
    expect(JSON.stringify(after.content)).not.toContain("changed");
    expect(requestAttempt(after).state).toBe(S.Reserved);
  });

  test("move and withdrawal refuse held and invalid requests while an unrelated withdrawal proceeds", async () => {
    const { env, session, uow } = await runningTurn();
    const held = await addRequest(uow, session.id, 1, {
      options: (id) => attemptOptions(session.id, id, S.Reserved),
    });
    const invalid = await addRequest(uow, session.id, 2, {
      options: () => ({ [REQUEST_ATTEMPT]: "broken" }),
    });
    const normal = await addRequest(uow, session.id, 3);
    await uow.commit();

    await expect(moveQueued(env, { caller: ann, sessionId: session.id, requestId: held.id, beforeRequestId: null })).rejects.toMatchObject({
      code: "delivery_pending",
    });
    await expect(moveQueued(env, { caller: ann, sessionId: session.id, requestId: invalid.id, beforeRequestId: null })).rejects.toMatchObject({
      code: "delivery_pending",
    });
    expect(await withdrawRequest(env, { caller: ann, sessionId: session.id, requestId: held.id })).toMatchObject({ withdrawn: false });
    expect(await withdrawRequest(env, { caller: ann, sessionId: session.id, requestId: invalid.id })).toMatchObject({ withdrawn: false });
    expect(await withdrawRequest(env, { caller: ann, sessionId: session.id, requestId: normal.id })).toMatchObject({ withdrawn: true });
    await uow.commit();
    expect((await uow.requests.get(held.id))?.state).toBe(SessionRequestState.Queued);
    expect((await uow.requests.get(invalid.id))?.state).toBe(SessionRequestState.Queued);
  });
});

describe("crash recovery persists uncertain attempts", () => {
  test("the stale-turn sweep converts matching dead-owner attempts including accepted input and preserves live and invalid rows", async () => {
    const { running, other, session, timeline } = await twoProcesses(new ScriptedGenerator(answer("ok")));
    const turn = await seedTurn(running.uow, session, timeline, 1, {
      state: SessionTurnState.Running,
      claimedBy: "dead-worker",
      startedAt: START,
      lastEventAt: START,
    });
    const reserved = await addRequest(running.uow, session.id, 1, {
      options: (id) => attemptOptions(session.id, id, S.Reserved, { keep: "yes" }, "dead-worker", turn.id),
    });
    const awaiting = await addRequest(running.uow, session.id, 2, {
      options: (id) => attemptOptions(session.id, id, S.Awaiting, {}, "dead-worker", turn.id),
    });
    const accepted = await addRequest(running.uow, session.id, 3, {
      options: (id) => attemptOptions(session.id, id, S.Accepted, {}, "dead-worker", turn.id),
    });
    const live = await addRequest(running.uow, session.id, 4, {
      options: (id) => attemptOptions(session.id, id, S.Reserved, {}, "live-worker", turn.id),
    });
    const invalid = await addRequest(running.uow, session.id, 5, {
      options: () => ({ keep: "yes", [REQUEST_ATTEMPT]: "broken" }),
    });
    await running.uow.commit();

    const swept = await recoverStaleTurns(other, { idleForSeconds: 300, workerGone: (id) => id === "dead-worker" });

    expect(swept.recovered).toEqual([turn.id]);
    expect([...swept.requestAttempts.recovered].sort()).toEqual([reserved.id, awaiting.id, accepted.id].sort());
    expect(swept.requestAttempts.invalid).toEqual([invalid.id]);

    const storedReserved = (await running.uow.requests.get(reserved.id))!;
    const storedAwaiting = (await running.uow.requests.get(awaiting.id))!;
    expect(storedReserved.state).toBe(SessionRequestState.Queued);
    expect(storedReserved.options.keep).toBe("yes");
    expect(requestAttempt(storedReserved)).toMatchObject({ state: S.Uncertain, cause: RequestAttemptUncertainty.Crash, receipt: null });
    expect(requestAttempt(storedAwaiting)).toMatchObject({ state: S.Uncertain, cause: RequestAttemptUncertainty.Crash, receipt: "rcpt-1" });
    expect(requestAttempt((await running.uow.requests.get(accepted.id))!)).toMatchObject({
      state: S.Uncertain,
      cause: RequestAttemptUncertainty.Crash,
      receipt: "rcpt-1",
    });
    expect(requestAttempt((await running.uow.requests.get(live.id))!)).toMatchObject({ state: S.Reserved, owner: "live-worker" });
    const storedInvalid = (await running.uow.requests.get(invalid.id))!;
    expect(storedInvalid.options).toEqual({ keep: "yes", [REQUEST_ATTEMPT]: "broken" });
    expect(requestHasUnresolvedAttempt(storedInvalid)).toBe(true);

    const again = await recoverRequestAttempts(running, { sessionId: session.id, ownerGone: (owner) => owner === "dead-worker" });
    expect(again).toEqual({ recovered: [], invalid: [invalid.id] });
  });

  test("without owner loss evidence a reservation is not turned uncertain", async () => {
    const { env, uow, session } = await freshEnv(new ScriptedGenerator(answer("ok")));
    const request = await addRequest(uow, session.id, 1, {
      options: (id) => attemptOptions(session.id, id, S.Awaiting, {}, "alive-worker"),
    });
    await uow.commit();

    expect(await recoverRequestAttempts(env, { sessionId: session.id })).toEqual({ recovered: [], invalid: [] });
    expect(requestAttempt((await uow.requests.get(request.id))!)).toMatchObject({ state: S.Awaiting, owner: "alive-worker" });
  });
});
