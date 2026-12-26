import { describe, expect, test } from "bun:test";

import {
  REQUEST_ATTEMPT,
  RequestAttemptResolution,
  RequestAttemptState,
  RequestAttemptUncertainty,
  RequestEventKind,
  SessionRequestKind,
  SessionRequestState,
  SessionTurnState,
  TAKEN_BY,
  newSessionRequest,
  requestAttempt,
  withRequestAttempt,
} from "@agent-harness/sessions/records/index";
import type { RequestAttempt, SessionRequest } from "@agent-harness/sessions/records/index";
import type { ISessionUnitOfWork } from "@agent-harness/sessions/repositories/UnitOfWork";
import { recoverStaleTurns } from "@agent-harness/sessions/services/SessionRecovery";
import { type IStorage, openStorage } from "@agent-harness/storage/Storage";
import { provision, shutdown } from "../bdd/storage/postgres";
import { ScriptedGenerator, answer } from "../agent/EngineSupport";
import { START, freshEnv, seedSession, seedTurn, userMessage } from "./ServicesCSupport";

const S = RequestAttemptState;
const RECOVERABLE = [S.Reserved, S.Awaiting, S.Accepted, S.Applied] as const;

function attemptOf(
  sessionId: string,
  requestId: string,
  state: RequestAttemptState,
  turnId: string,
  owner = "inline",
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
      return { state: S.Resolved, ...identity, resolution: RequestAttemptResolution.Dismissed };
  }
}

async function addRequest(
  uow: ISessionUnitOfWork,
  sessionId: string,
  seq: number,
  init: { readonly kind?: SessionRequestKind; readonly options?: (requestId: string) => Record<string, unknown> } = {},
): Promise<SessionRequest> {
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
  await uow.requests.add(request);
  return request;
}

async function addAttemptRequest(
  uow: ISessionUnitOfWork,
  sessionId: string,
  seq: number,
  state: RequestAttemptState,
  turnId: string,
  owner = "inline",
  receipt: string | null = "rcpt-1",
): Promise<SessionRequest> {
  return await addRequest(uow, sessionId, seq, {
    options: (id) => withRequestAttempt({ [TAKEN_BY]: turnId }, attemptOf(sessionId, id, state, turnId, owner, receipt)),
  });
}

function idsOf(requests: readonly SessionRequest[]): string[] {
  return requests.map((request) => request.id);
}

describe("targeted queued-attempt repository paging", () => {
  test("selects only recoverable queued attempts and pages them stably by id", async () => {
    const { uow, session } = await freshEnv(new ScriptedGenerator(answer("ok")));
    const recoverable: SessionRequest[] = [];
    for (const [index, state] of RECOVERABLE.entries()) {
      recoverable.push(await addAttemptRequest(uow, session.id, index + 1, state, "turn-x", "inline", `rcpt-${index}`));
    }
    await addRequest(uow, session.id, 10, {
      options: (id) => withRequestAttempt({}, attemptOf(session.id, id, S.Uncertain, "turn-x")),
    });
    await addRequest(uow, session.id, 11, {
      options: (id) => withRequestAttempt({}, attemptOf(session.id, id, S.Resolved, "turn-x")),
    });
    await addRequest(uow, session.id, 12, { options: () => ({ [REQUEST_ATTEMPT]: "broken" }) });
    await addRequest(uow, session.id, 13);
    const dropped = await addAttemptRequest(uow, session.id, 14, S.Accepted, "turn-x");
    await uow.requests.move(dropped, RequestEventKind.Drop);
    await uow.commit();

    const collected: string[] = [];
    let afterId: string | null = null;
    for (;;) {
      const page = await uow.requests.queuedAttempts({ states: RECOVERABLE, afterId, limit: 1 });
      await uow.commit();
      if (page.length === 0) {
        break;
      }
      expect(page).toHaveLength(1);
      collected.push(page[0]!.id);
      expect(await uow.requests.queuedAttempts({ states: RECOVERABLE, afterId: page[0]!.id, limit: 0 })).toEqual([]);
      afterId = page[0]!.id;
    }
    expect(collected).toEqual(idsOf(recoverable).sort());
    expect(new Set(collected).size).toBe(recoverable.length);
    expect(recoverable.every((request) => request.state === SessionRequestState.Queued)).toBe(true);
  });
});

describe("recovery paging across closed sessions", () => {
  test("recovers older closed turns beyond a one-row page while settled, invalid and live candidates do not starve or move", async () => {
    const { env, uow } = await freshEnv(new ScriptedGenerator(answer("ok")));
    const closed: SessionRequest[] = [];
    for (let index = 0; index < 3; index += 1) {
      const seeded = await seedSession(uow, { ownerId: "ann" });
      const turn = await seedTurn(uow, seeded.session, seeded.timeline, 1, {
        state: SessionTurnState.FinalAnswer,
        claimedBy: "inline",
        startedAt: START,
        endedAt: START,
        lastEventAt: START,
      });
      closed.push(await addAttemptRequest(uow, seeded.session.id, 1, S.Accepted, turn.id, "inline", `rcpt-closed-${index}`));
    }

    const settledWorld = await seedSession(uow, { ownerId: "ann" });
    const settledTurn = await seedTurn(uow, settledWorld.session, settledWorld.timeline, 1, {
      state: SessionTurnState.FinalAnswer,
      claimedBy: "inline",
      startedAt: START,
      endedAt: START,
      lastEventAt: START,
    });
    const settled = await addAttemptRequest(uow, settledWorld.session.id, 1, S.Uncertain, settledTurn.id, "inline", "rcpt-settled");
    const settledBefore = requestAttempt(settled);
    const invalid = await addRequest(uow, settledWorld.session.id, 2, {
      options: () => ({ [REQUEST_ATTEMPT]: "broken", [TAKEN_BY]: settledTurn.id }),
    });

    const liveWorld = await seedSession(uow, { ownerId: "ann" });
    const liveTurn = await seedTurn(uow, liveWorld.session, liveWorld.timeline, 1, {
      state: SessionTurnState.Running,
      claimedBy: "inline",
      startedAt: START,
      lastEventAt: START,
    });
    const live = await addAttemptRequest(uow, liveWorld.session.id, 1, S.Accepted, liveTurn.id, "inline", "rcpt-live");
    await uow.commit();

    const swept = await recoverStaleTurns(env, { idleForSeconds: 300, limit: 1 });
    expect(swept.recovered).toEqual([]);
    expect([...swept.requestAttempts.recovered].sort()).toEqual(idsOf(closed).sort());

    for (const [index, request] of closed.entries()) {
      const stored = (await uow.requests.get(request.id))!;
      expect(stored.state).toBe(SessionRequestState.Queued);
      expect(requestAttempt(stored)).toMatchObject({
        state: S.Uncertain,
        cause: RequestAttemptUncertainty.TerminalExit,
        receipt: `rcpt-closed-${index}`,
      });
    }
    expect(requestAttempt((await uow.requests.get(settled.id))!)).toEqual(settledBefore);
    expect((await uow.requests.get(invalid.id))!.options[REQUEST_ATTEMPT]).toBe("broken");
    expect((await uow.requests.get(live.id))!).toMatchObject({ state: SessionRequestState.Queued });
    expect(requestAttempt((await uow.requests.get(live.id))!)).toMatchObject({
      state: S.Accepted,
      receipt: "rcpt-live",
    });

    const closedAfter = await Promise.all(closed.map(async (request) => requestAttempt((await uow.requests.get(request.id))!)));
    const again = await recoverStaleTurns(env, { idleForSeconds: 300, limit: 1 });
    expect(again.recovered).toEqual([]);
    expect(again.requestAttempts.recovered).toEqual([]);
    for (const [index, request] of closed.entries()) {
      expect(requestAttempt((await uow.requests.get(request.id))!)).toEqual(closedAfter[index]!);
    }
  });
});

describe("PostgreSQL queued-attempt query", () => {
  test(
    "filters recoverable states and pages stably by id on PostgreSQL",
    async () => {
      let storage: IStorage | null = null;
      let made: Awaited<ReturnType<typeof provision>> | null = null;
      try {
        made = await provision();
        storage = await openStorage(made.url, { poolSize: 4 });
        await storage.createSchema();
        const uow = await storage.unitOfWork();
        const { session } = await seedSession(uow, { ownerId: "ann" });
        const recoverable: SessionRequest[] = [];
        for (const [index, state] of RECOVERABLE.entries()) {
          recoverable.push(await addAttemptRequest(uow, session.id, index + 1, state, "turn-x", "inline", `rcpt-${index}`));
        }
        await addRequest(uow, session.id, 10, {
          options: (id) => withRequestAttempt({}, attemptOf(session.id, id, S.Uncertain, "turn-x")),
        });
        await addRequest(uow, session.id, 11, {
          options: (id) => withRequestAttempt({}, attemptOf(session.id, id, S.Resolved, "turn-x")),
        });
        await addRequest(uow, session.id, 12, { options: () => ({ [REQUEST_ATTEMPT]: "broken" }) });
        await addRequest(uow, session.id, 13);
        const dropped = await addAttemptRequest(uow, session.id, 14, S.Accepted, "turn-x");
        await uow.requests.move(dropped, RequestEventKind.Drop);
        await uow.commit();

        const collected: string[] = [];
        let afterId: string | null = null;
        for (;;) {
          const page = await uow.requests.queuedAttempts({ states: RECOVERABLE, afterId, limit: 1 });
          await uow.commit();
          if (page.length === 0) {
            break;
          }
          expect(page).toHaveLength(1);
          expect([...RECOVERABLE]).toContain(requestAttempt(page[0]!).state as (typeof RECOVERABLE)[number]);
          collected.push(page[0]!.id);
          afterId = page[0]!.id;
        }
        expect(collected).toEqual(idsOf(recoverable).sort());
        expect(new Set(collected).size).toBe(recoverable.length);
      } finally {
        await storage?.close().catch(() => undefined);
        await made?.stop?.().catch(() => undefined);
        await shutdown();
      }
    },
    120_000,
  );
});
