import { describe, expect, test } from "bun:test";

import type { AiCaller } from "@agent-harness/core/Caller";
import {
  EDITED_AT,
  PROMOTED_AT,
  REQUEST_ATTEMPT,
  RequestAttemptResolution,
  RequestAttemptState,
  RequestAttemptUncertainty,
  STEER_NO_INTERRUPT,
  SessionRequestDisposition,
  SessionRequestKind,
  SessionRequestState,
  SessionTurnState,
  TAKEN_BY,
  newSessionRequest,
  requestAttempt,
  requestHasUnresolvedAttempt,
  requestTakenBy,
  type Session,
  type SessionRequest,
} from "@agent-harness/sessions/records/index";
import type { ISessionUnitOfWork } from "@agent-harness/sessions/repositories/UnitOfWork";
import { drainQueue } from "@agent-harness/sessions/services/QueueDrain";
import {
  resolveSteerDelivery,
  type ResolveSteerDeliveryInput,
} from "@agent-harness/sessions/services/ResolveSteerDelivery";
import { ScriptedGenerator, answer } from "../agent/EngineSupport";
import { START, ann, bob, freshEnv, twoProcesses, userMessage } from "./ServicesCSupport";

type SeedOptions = {
  readonly kind?: SessionRequestKind;
  readonly disposition?: SessionRequestDisposition;
  readonly state?: SessionRequestState;
  readonly attempt?: Record<string, unknown> | "missing" | "malformed";
  readonly extraOptions?: Record<string, unknown>;
  readonly turnId?: string;
};

function craftedRequest(sessionId: string, seq: number, options: SeedOptions): SessionRequest {
  const request = newSessionRequest({
    sessionId,
    seq,
    content: userMessage("m-1", "uncertain text"),
    authorId: ann.id,
    authorKind: ann.kind,
    kind: options.kind ?? SessionRequestKind.Steer,
    disposition: options.disposition ?? SessionRequestDisposition.Inject,
    state: options.state ?? SessionRequestState.Queued,
    options: {
      settings: { budget: { maxSteps: 4 } },
      instructions: "keep instructions",
      stream: false,
      metadata: { origin: "test" },
      references: [{ kind: "file", id: "f-1" }],
      ...(options.extraOptions ?? {}),
    },
    expiresAt: new Date(START.getTime() + 60_000),
  });
  if (options.attempt !== "missing") {
    request.options = {
      ...request.options,
      [REQUEST_ATTEMPT]:
        options.attempt === "malformed"
          ? "broken"
          : {
              state: RequestAttemptState.Uncertain,
              sessionId,
              requestId: request.id,
              turnId: options.turnId ?? "turn-1",
              attemptId: "attempt-1",
              owner: "worker-1",
              cause: RequestAttemptUncertainty.AmbiguousWrite,
              receipt: null,
              ...(options.attempt ?? {}),
            },
    };
  }
  return request;
}

async function addUncertain(uow: ISessionUnitOfWork, session: Session, options: SeedOptions = {}): Promise<SessionRequest> {
  const request = craftedRequest(session.id, await uow.requests.nextSeq(session.id), options);
  await uow.requests.add(request);
  await uow.commit();
  return request;
}

function inputOf(
  sessionId: string,
  requestId: string,
  resolution: RequestAttemptResolution,
  options: {
    readonly attemptId?: string;
    readonly acknowledgeDuplicateRisk?: boolean;
    readonly sessionId?: string;
    readonly requestId?: string;
    readonly caller?: AiCaller;
  } = {},
): ResolveSteerDeliveryInput {
  return {
    caller: options.caller ?? ann,
    sessionId: options.sessionId ?? sessionId,
    requestId: options.requestId ?? requestId,
    attemptId: options.attemptId ?? "attempt-1",
    resolution,
    ...(options.acknowledgeDuplicateRisk === undefined ? {} : { acknowledgeDuplicateRisk: options.acknowledgeDuplicateRisk }),
  };
}

async function world(options: SeedOptions = {}) {
  const made = await freshEnv(new ScriptedGenerator(answer("ok")));
  const request = await addUncertain(made.uow, made.session, options);
  return {
    ...made,
    request,
    input: (
      resolution: RequestAttemptResolution,
      overrides: Parameters<typeof inputOf>[3] = {},
    ) => inputOf(made.session.id, request.id, resolution, overrides),
  };
}

async function expectUnchanged(w: Awaited<ReturnType<typeof world>>): Promise<void> {
  const stored = (await w.uow.requests.get(w.request.id))!;
  expect(stored.state).toBe(SessionRequestState.Queued);
  expect(requestAttempt(stored)).toMatchObject({ state: RequestAttemptState.Uncertain, attemptId: "attempt-1" });
  expect(requestHasUnresolvedAttempt(stored)).toBe(true);
  expect((await w.uow.requests.ofSession(w.session.id)).map((request) => request.id)).toEqual([w.request.id]);
}

describe("resolving uncertain steer delivery", () => {
  test("dismiss retires the original once and a retry succeeds without changes", async () => {
    const w = await world();
    const first = await resolveSteerDelivery(w.env, w.input(RequestAttemptResolution.Dismissed));

    expect(first.created).toBe(false);
    expect(first.replacement).toBeNull();
    expect(first.resolution).toBe(RequestAttemptResolution.Dismissed);
    expect(first.request.state).toBe(SessionRequestState.Withdrawn);
    expect(requestAttempt(first.request)).toMatchObject({
      state: RequestAttemptState.Resolved,
      resolution: RequestAttemptResolution.Dismissed,
      attemptId: "attempt-1",
    });
    expect(requestHasUnresolvedAttempt(first.request)).toBe(false);
    await w.uow.commit();
    expect((await w.uow.requests.get(w.request.id))?.state).toBe(SessionRequestState.Withdrawn);
    expect(await w.uow.requests.queued(w.session.id)).toEqual([]);

    const retry = await resolveSteerDelivery(w.env, w.input(RequestAttemptResolution.Dismissed));
    expect(retry.created).toBe(false);
    expect(retry.replacement).toBeNull();
    expect(retry.request.state).toBe(SessionRequestState.Withdrawn);
    expect((await w.uow.requests.ofSession(w.session.id)).map((request) => request.id)).toEqual([w.request.id]);
    await w.uow.commit();

    await expect(
      resolveSteerDelivery(w.env, w.input(RequestAttemptResolution.Resent, { acknowledgeDuplicateRisk: true })),
    ).rejects.toMatchObject({ code: "attempt_already_resolved" });
  });

  test("resend refuses without explicit duplicate risk acknowledgment and changes nothing", async () => {
    const w = await world({ extraOptions: { [TAKEN_BY]: "turn-1" } });
    await expect(resolveSteerDelivery(w.env, w.input(RequestAttemptResolution.Resent))).rejects.toMatchObject({
      code: "duplicate_risk_unacknowledged",
    });
    await expect(
      resolveSteerDelivery(w.env, w.input(RequestAttemptResolution.Resent, { acknowledgeDuplicateRisk: false })),
    ).rejects.toMatchObject({ code: "duplicate_risk_unacknowledged" });
    await w.uow.commit();
    await expectUnchanged(w);
  });

  test("resend retires the original and creates one fresh ordinary queued request without delivery metadata", async () => {
    const w = await world({
      extraOptions: {
        [TAKEN_BY]: "turn-1",
        [STEER_NO_INTERRUPT]: true,
        [PROMOTED_AT]: "2026-01-01T00:00:00.000Z",
        [EDITED_AT]: "2026-01-01T00:00:00.000Z",
        when_idle: "refuse",
        custom: { keep: true },
      },
    });
    const first = await resolveSteerDelivery(w.env, w.input(RequestAttemptResolution.Resent, { acknowledgeDuplicateRisk: true }));
    const replacement = first.replacement!;

    expect(first.created).toBe(true);
    expect(first.resolution).toBe(RequestAttemptResolution.Resent);
    expect(first.request.state).toBe(SessionRequestState.Withdrawn);
    expect(requestAttempt(first.request)).toMatchObject({
      state: RequestAttemptState.Resolved,
      resolution: RequestAttemptResolution.Resent,
      attemptId: "attempt-1",
    });
    expect(replacement.id).not.toBe(w.request.id);
    expect(replacement).toMatchObject({
      sessionId: w.session.id,
      kind: SessionRequestKind.Message,
      disposition: SessionRequestDisposition.NextTurn,
      state: SessionRequestState.Queued,
      authorId: ann.id,
      authorKind: ann.kind,
    });
    expect(replacement.seq).toBeGreaterThan(w.request.seq);
    expect(replacement.content.content[0]).toMatchObject({ kind: "text", text: "uncertain text" });
    expect(replacement.content.id).not.toBe(w.request.content.id);
    expect(replacement.options).not.toHaveProperty(REQUEST_ATTEMPT);
    expect(replacement.options).not.toHaveProperty(TAKEN_BY);
    expect(replacement.options).not.toHaveProperty(STEER_NO_INTERRUPT);
    expect(replacement.options).not.toHaveProperty(PROMOTED_AT);
    expect(replacement.options).not.toHaveProperty(EDITED_AT);
    expect(replacement.options["when_idle"]).toBeUndefined();
    expect(replacement.options.settings).toEqual({ budget: { maxSteps: 4 } });
    expect(replacement.options.instructions).toBe("keep instructions");
    expect(replacement.options.metadata).toEqual({ origin: "test" });
    expect(replacement.options.references).toEqual([{ kind: "file", id: "f-1" }]);
    expect(replacement.options.custom).toEqual({ keep: true });
    expect(requestTakenBy(replacement)).toBeNull();
    expect(requestHasUnresolvedAttempt(replacement)).toBe(false);
    await w.uow.commit();

    const retry = await resolveSteerDelivery(w.env, w.input(RequestAttemptResolution.Resent, { acknowledgeDuplicateRisk: true }));
    expect(retry.created).toBe(false);
    expect(retry.replacement?.id).toBe(replacement.id);
    expect(retry.request.state).toBe(SessionRequestState.Withdrawn);
    await w.uow.commit();
    const all = await w.uow.requests.ofSession(w.session.id);
    expect(all.map((request) => request.id).sort()).toEqual([w.request.id, replacement.id].sort());
    expect(all.filter((request) => request.state === SessionRequestState.Queued).map((request) => request.id)).toEqual([
      replacement.id,
    ]);
    expect((await w.uow.requests.queued(w.session.id)).map((request) => request.id)).toEqual([replacement.id]);
  });

  test("an unrelated pre-existing request with the derived replacement key is never adopted as the resend", async () => {
    const w = await world({ extraOptions: { custom: { keep: true } } });
    const unrelated = newSessionRequest({
      sessionId: w.session.id,
      seq: await w.uow.requests.nextSeq(w.session.id),
      content: userMessage("m-unrelated", "unrelated message"),
      authorId: bob.id,
      authorKind: bob.kind,
      kind: SessionRequestKind.Message,
      disposition: SessionRequestDisposition.NextTurn,
      options: { custom: { unrelated: true } },
      idempotencyKey: `steer-delivery-resend:${w.request.id}:attempt-1`,
    });
    await w.uow.requests.add(unrelated);
    await w.uow.commit();

    const first = await resolveSteerDelivery(w.env, w.input(RequestAttemptResolution.Resent, { acknowledgeDuplicateRisk: true }));
    expect(first.created).toBe(true);
    expect(first.replacement?.id).not.toBe(unrelated.id);
    expect(first.replacement?.options.custom).toEqual({ keep: true });
    expect(first.replacement?.idempotencyKey).not.toBe(unrelated.idempotencyKey);
    await w.uow.commit();

    const retry = await resolveSteerDelivery(w.env, w.input(RequestAttemptResolution.Resent, { acknowledgeDuplicateRisk: true }));
    expect(retry.created).toBe(false);
    expect(retry.replacement?.id).toBe(first.replacement?.id);
    await w.uow.commit();
    const all = await w.uow.requests.ofSession(w.session.id);
    expect(all.filter((request) => request.state === SessionRequestState.Queued).map((request) => request.id).sort()).toEqual(
      [unrelated.id, first.replacement!.id].sort(),
    );
  });

  test("rejects malformed attempt metadata without touching the request", async () => {
    const w = await world({ attempt: "malformed" });
    await expect(resolveSteerDelivery(w.env, w.input(RequestAttemptResolution.Dismissed))).rejects.toMatchObject({
      code: "invalid_request_attempt",
    });
    await w.uow.commit();
    const stored = (await w.uow.requests.get(w.request.id))!;
    expect(stored.state).toBe(SessionRequestState.Queued);
    expect(stored.options[REQUEST_ATTEMPT]).toBe("broken");
    expect((await w.uow.requests.ofSession(w.session.id)).map((request) => request.id)).toEqual([w.request.id]);
  });

  test.each([
    ["missing", "missing"],
    ["none", { state: RequestAttemptState.None }],
    ["reserved", { state: RequestAttemptState.Reserved }],
    ["awaiting", { state: RequestAttemptState.Awaiting, receipt: null }],
    ["accepted", { state: RequestAttemptState.Accepted, receipt: null }],
    ["applied", { state: RequestAttemptState.Applied }],
  ] as const)("rejects a %s attempt as not uncertain", async (_name, attempt) => {
    const w = await world({ attempt });
    await expect(resolveSteerDelivery(w.env, w.input(RequestAttemptResolution.Dismissed))).rejects.toMatchObject({
      code: "request_not_uncertain",
    });
    await w.uow.commit();
    const stored = (await w.uow.requests.get(w.request.id))!;
    expect(stored.state).toBe(SessionRequestState.Queued);
    expect((await w.uow.requests.ofSession(w.session.id)).map((request) => request.id)).toEqual([w.request.id]);
  });

  test("rejects stale session, request and attempt identities and unauthorized callers", async () => {
    const w = await world();
    await expect(resolveSteerDelivery(w.env, w.input(RequestAttemptResolution.Dismissed, { attemptId: "attempt-other" }))).rejects.toMatchObject({
      code: "attempt_mismatch",
    });
    await expect(resolveSteerDelivery(w.env, w.input(RequestAttemptResolution.Dismissed, { requestId: "missing-request" }))).rejects.toMatchObject({
      code: "request_not_found",
    });
    await expect(resolveSteerDelivery(w.env, w.input(RequestAttemptResolution.Dismissed, { sessionId: "missing-session" }))).rejects.toMatchObject({
      code: "session_not_found",
    });
    await expect(resolveSteerDelivery(w.env, w.input(RequestAttemptResolution.Dismissed, { caller: bob }))).rejects.toMatchObject({
      code: "session_not_found",
    });
    await w.uow.commit();
    await expectUnchanged(w);

    const wrongRequest = await world({ attempt: { requestId: "another-request" } });
    await expect(resolveSteerDelivery(wrongRequest.env, wrongRequest.input(RequestAttemptResolution.Dismissed))).rejects.toMatchObject({
      code: "attempt_mismatch",
    });
    const wrongSession = await world({ attempt: { sessionId: "another-session" } });
    await expect(resolveSteerDelivery(wrongSession.env, wrongSession.input(RequestAttemptResolution.Dismissed))).rejects.toMatchObject({
      code: "attempt_mismatch",
    });
  });

  test("rejects a non-steer request and an uncertain attempt whose request is not queued", async () => {
    const message = await world({ kind: SessionRequestKind.Message, disposition: SessionRequestDisposition.NextTurn });
    await expect(resolveSteerDelivery(message.env, message.input(RequestAttemptResolution.Dismissed))).rejects.toMatchObject({
      code: "request_not_a_steer",
    });
    await message.uow.commit();
    await expectUnchanged(message);

    const retired = await world({ state: SessionRequestState.Dropped });
    await expect(resolveSteerDelivery(retired.env, retired.input(RequestAttemptResolution.Dismissed))).rejects.toMatchObject({
      code: "request_not_queued",
    });
  });
});

describe("resolving uncertain steer delivery: rollback and queue eligibility", () => {
  test("a failed transaction rolls back the retirement and leaves the original uncertain", async () => {
    const { running, other, session } = await twoProcesses(new ScriptedGenerator(answer("ok")));
    const request = await addUncertain(running.uow, session);
    const failing = new Proxy(running.uow, {
      get(target, key) {
        if (key === "requests") {
          return new Proxy(target.requests, {
            get(repo, method) {
              if (method === "add") {
                return async () => {
                  throw new Error("injected add failure");
                };
              }
              const value = Reflect.get(repo, method);
              return typeof value === "function" ? value.bind(repo) : value;
            },
          });
        }
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const env = { ...running, uow: failing };
    await expect(
      resolveSteerDelivery(env, inputOf(session.id, request.id, RequestAttemptResolution.Resent, { acknowledgeDuplicateRisk: true })),
    ).rejects.toThrow("injected add failure");
    await running.uow.rollback();

    const original = await other.uow.requests.get(request.id);
    expect(original?.state).toBe(SessionRequestState.Queued);
    expect(requestAttempt(original!)).toMatchObject({ state: RequestAttemptState.Uncertain, attemptId: "attempt-1" });
    expect((await other.uow.requests.ofSession(session.id)).map((one) => one.id)).toEqual([request.id]);
  });

  test("an uncommitted resend is rolled back with no replacement once the unit rolls back", async () => {
    const { running, other, session } = await twoProcesses(new ScriptedGenerator(answer("ok")));
    const request = await addUncertain(running.uow, session);
    const out = await resolveSteerDelivery(
      running,
      inputOf(session.id, request.id, RequestAttemptResolution.Resent, { acknowledgeDuplicateRisk: true }),
    );
    expect(out.created).toBe(true);
    await running.uow.rollback();

    const original = await other.uow.requests.get(request.id);
    expect(original?.state).toBe(SessionRequestState.Queued);
    expect(requestAttempt(original!)).toMatchObject({ state: RequestAttemptState.Uncertain, attemptId: "attempt-1" });
    expect((await other.uow.requests.ofSession(session.id)).map((one) => one.id)).toEqual([request.id]);
  });

  test("resend creates an ordinary queued message for normal draining without replaying the uncertain steer", async () => {
    const w = await world({ extraOptions: { [TAKEN_BY]: "turn-1", [STEER_NO_INTERRUPT]: true } });
    expect(await drainQueue(w.env, w.session)).toBeNull();
    expect(await w.uow.turns.current(w.session.id)).toBeNull();
    await w.uow.commit();

    const out = await resolveSteerDelivery(w.env, w.input(RequestAttemptResolution.Resent, { acknowledgeDuplicateRisk: true }));
    const replacement = out.replacement!;
    await w.uow.commit();
    expect(await w.uow.turns.current(w.session.id)).toBeNull();
    expect((await w.uow.requests.get(w.request.id))?.state).toBe(SessionRequestState.Withdrawn);

    const turn = await drainQueue(w.env, w.session);
    expect(turn).not.toBeNull();
    expect(turn?.state).toBe(SessionTurnState.Pending);
    await w.uow.commit();

    const original = (await w.uow.requests.get(w.request.id))!;
    expect(original.state).toBe(SessionRequestState.Withdrawn);
    expect(original.appliedToTurnId).toBeNull();
    const stored = (await w.uow.requests.get(replacement.id))!;
    expect(stored).toMatchObject({ state: SessionRequestState.Applied, appliedToTurnId: turn!.id });
    expect(requestHasUnresolvedAttempt(stored)).toBe(false);
    expect(JSON.stringify((await w.uow.turns.get(turn!.id))?.request)).toContain("uncertain text");
  });
});
