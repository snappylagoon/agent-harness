import { describe, expect, test } from "bun:test";

import {
  REQUEST_ATTEMPT,
  REQUEST_ATTEMPT_STATES,
  REQUEST_STATES,
  RequestAttemptEventKind,
  RequestAttemptResolution,
  RequestAttemptState,
  RequestAttemptUncertainty,
  STEER_NO_INTERRUPT,
  SessionRequestState,
  TAKEN_BY,
  attemptUnresolved,
  recoverRequestAttempt,
  requestAttempt,
  requestAttemptStep,
  requestHasUnresolvedAttempt,
  withRequestAttempt,
} from "@agent-harness/sessions/records/index";
import type { RequestAttempt, RequestAttemptEvent, RequestAttemptIdentity } from "@agent-harness/sessions/records/index";

const S = RequestAttemptState;
const K = RequestAttemptEventKind;
const U = RequestAttemptUncertainty;
const R = RequestAttemptResolution;

const ID: RequestAttemptIdentity = { sessionId: "s1", requestId: "r1", turnId: "t1", attemptId: "a1", owner: "w1" };

const ATTEMPTS: Readonly<Record<RequestAttemptState, RequestAttempt>> = {
  [S.None]: { state: S.None },
  [S.Reserved]: { state: S.Reserved, ...ID },
  [S.Awaiting]: { state: S.Awaiting, ...ID, receipt: null },
  [S.Accepted]: { state: S.Accepted, ...ID, receipt: null },
  [S.Applied]: { state: S.Applied, ...ID },
  [S.Uncertain]: { state: S.Uncertain, ...ID, cause: U.Deadline, receipt: null },
  [S.Resolved]: { state: S.Resolved, ...ID, resolution: R.Dismissed },
};

const EVENTS: readonly RequestAttemptEvent[] = [
  { kind: K.Reserve, ...ID, attemptId: "a2" },
  { kind: K.Write, ...ID },
  { kind: K.Receipt, ...ID, receipt: "rcpt-1" },
  { kind: K.Release, ...ID },
  { kind: K.Accept, ...ID },
  { kind: K.Accept, ...ID, receipt: "rcpt-2" },
  { kind: K.Apply, ...ID },
  { kind: K.Uncertain, ...ID, cause: U.AmbiguousWrite },
  { kind: K.Resolve, ...ID, resolution: R.Dismissed },
  { kind: K.Resolve, ...ID, resolution: R.Resent },
];

function identityOf(attempt: RequestAttempt): RequestAttemptIdentity {
  if (attempt.state === S.None) {
    throw new Error("none has no identity");
  }
  const { sessionId, requestId, turnId, attemptId, owner } = attempt;
  return { sessionId, requestId, turnId, attemptId, owner };
}

function expected(attempt: RequestAttempt, event: RequestAttemptEvent): RequestAttempt | null {
  switch (event.kind) {
    case K.Reserve:
      return attempt.state === S.None
        ? { state: S.Reserved, sessionId: event.sessionId, requestId: event.requestId, turnId: event.turnId, attemptId: event.attemptId, owner: event.owner }
        : null;
    case K.Write:
      return attempt.state === S.Reserved
        ? { state: S.Awaiting, ...identityOf(attempt), receipt: event.receipt ?? null }
        : null;
    case K.Receipt:
      return attempt.state === S.Awaiting && attempt.receipt === null
        ? { ...attempt, receipt: event.receipt }
        : null;
    case K.Release:
      return attempt.state === S.Reserved || attempt.state === S.Awaiting ? { state: S.None } : null;
    case K.Accept:
      return attempt.state === S.Awaiting
        ? { state: S.Accepted, ...identityOf(attempt), receipt: event.receipt ?? attempt.receipt }
        : null;
    case K.Apply:
      return attempt.state === S.Accepted ? { state: S.Applied, ...identityOf(attempt) } : null;
    case K.Uncertain:
      if (attempt.state !== S.Reserved && attempt.state !== S.Awaiting) {
        return null;
      }
      return {
        state: S.Uncertain,
        ...identityOf(attempt),
        cause: event.cause,
        receipt: attempt.state === S.Awaiting ? attempt.receipt : null,
      };
    case K.Resolve:
      return attempt.state === S.Uncertain
        ? { state: S.Resolved, ...identityOf(attempt), resolution: event.resolution }
        : null;
    case K.Terminate:
      if (
        attempt.state !== S.Reserved &&
        attempt.state !== S.Awaiting &&
        attempt.state !== S.Accepted &&
        attempt.state !== S.Applied
      ) {
        return null;
      }
      return {
        state: S.Uncertain,
        ...identityOf(attempt),
        cause: event.cause,
        receipt: attempt.state === S.Awaiting || attempt.state === S.Accepted ? attempt.receipt : null,
      };
  }
}

describe("requestAttemptStep: every state against every event", () => {
  const attempts = REQUEST_ATTEMPT_STATES.map((state) => ATTEMPTS[state]);
  const rows = attempts.flatMap((attempt) => EVENTS.map((event) => [attempt, event] as const));
  test.each(rows)("%j, %j", (attempt, event) => {
    expect(requestAttemptStep(attempt, event)).toEqual(expected(attempt, event));
  });

  test("a later attempt is ignored once its reservation was released", () => {
    const released = requestAttemptStep(ATTEMPTS[S.Reserved], { kind: K.Release, ...ID });
    expect(released).toEqual({ state: S.None });
    const next = { kind: K.Reserve, ...ID, attemptId: "a2", owner: "w2" } as const;
    const reserved = requestAttemptStep(released!, next);
    expect(reserved).toEqual({ state: S.Reserved, ...ID, attemptId: "a2", owner: "w2" });
    expect(requestAttemptStep(reserved!, { kind: K.Write, ...ID, attemptId: "a1" })).toBeNull();
    expect(requestAttemptStep(reserved!, { kind: K.Write, ...ID, attemptId: "a2", owner: "w2" })).toEqual({
      state: S.Awaiting,
      ...ID,
      attemptId: "a2",
      owner: "w2",
      receipt: null,
    });
  });
});

describe("requestAttemptStep: stale and mismatched events do not move", () => {
  const staleAttempts = REQUEST_ATTEMPT_STATES.filter((state) => state !== S.None).map((state) => ATTEMPTS[state]);
  const mutationOf: readonly (readonly [string, Partial<RequestAttemptIdentity>])[] = [
    ["process", { owner: "w-other" }],
    ["session", { sessionId: "s-other" }],
    ["request", { requestId: "r-other" }],
    ["turn", { turnId: "t-other" }],
    ["attempt", { attemptId: "a-other" }],
  ];
  const callbackKinds = EVENTS.filter((event) => event.kind !== K.Reserve);
  const rows = staleAttempts.flatMap((attempt) =>
    callbackKinds.flatMap((event) => mutationOf.map(([field, change]) => [field, attempt, { ...event, ...change }] as const)),
  );
  test.each(rows)("%s: %j, %j", (_field, attempt, event) => {
    expect(requestAttemptStep(attempt, event)).toBeNull();
  });

  const identityFields = ["sessionId", "requestId", "turnId", "attemptId", "owner"] as const;
  const blankRows = identityFields.map((field) => [field, { kind: K.Reserve, ...ID, [field]: "" } as RequestAttemptEvent] as const);
  test.each(blankRows)("reserve with an empty %s does not reserve", (_field, event) => {
    expect(requestAttemptStep(ATTEMPTS[S.None], event)).toBeNull();
  });

  test("duplicate acceptance, later discard and repeated resolution are ignored", () => {
    const accepted: RequestAttempt = { state: S.Accepted, ...ID, receipt: "rcpt-1" };
    expect(requestAttemptStep(accepted, { kind: K.Accept, ...ID })).toBeNull();
    expect(requestAttemptStep(accepted, { kind: K.Release, ...ID })).toBeNull();
    expect(requestAttemptStep(accepted, { kind: K.Uncertain, ...ID, cause: U.TerminalExit })).toBeNull();
    const applied = requestAttemptStep(accepted, { kind: K.Apply, ...ID });
    expect(applied).toEqual({ state: S.Applied, ...ID });
    expect(requestAttemptStep(applied!, { kind: K.Apply, ...ID })).toBeNull();
    expect(requestAttemptStep(applied!, { kind: K.Release, ...ID })).toBeNull();
    const resolved = requestAttemptStep(ATTEMPTS[S.Uncertain], { kind: K.Resolve, ...ID, resolution: R.Dismissed });
    expect(requestAttemptStep(resolved!, { kind: K.Resolve, ...ID, resolution: R.Resent })).toBeNull();
    expect(requestAttemptStep(resolved!, { kind: K.Resolve, ...ID, resolution: R.Dismissed })).toBeNull();
  });

  test("an unknown call or resolution value is ignored", () => {
    expect(
      requestAttemptStep(ATTEMPTS[S.Reserved], { kind: K.Uncertain, ...ID, cause: "nonsense" as RequestAttemptUncertainty }),
    ).toBeNull();
    expect(
      requestAttemptStep(ATTEMPTS[S.Uncertain], { kind: K.Resolve, ...ID, resolution: "nonsense" as RequestAttemptResolution }),
    ).toBeNull();
  });
});

describe("requestAttemptStep: receipt tracking", () => {
  test("a write may supply a receipt and acceptance keeps it unless another is supplied", () => {
    const written = requestAttemptStep(ATTEMPTS[S.Reserved], { kind: K.Write, ...ID, receipt: "rcpt-write" });
    expect(written).toEqual({ state: S.Awaiting, ...ID, receipt: "rcpt-write" });
    expect(requestAttemptStep(written!, { kind: K.Accept, ...ID })).toEqual({ state: S.Accepted, ...ID, receipt: "rcpt-write" });
    expect(requestAttemptStep(written!, { kind: K.Accept, ...ID, receipt: "rcpt-accept" })).toEqual({
      state: S.Accepted,
      ...ID,
      receipt: "rcpt-accept",
    });
  });

  test("only the first supplied receipt is tracked while awaiting", () => {
    const awaiting = ATTEMPTS[S.Awaiting];
    const withReceipt = requestAttemptStep(awaiting, { kind: K.Receipt, ...ID, receipt: "rcpt-1" });
    expect(withReceipt).toEqual({ state: S.Awaiting, ...ID, receipt: "rcpt-1" });
    expect(requestAttemptStep(withReceipt!, { kind: K.Receipt, ...ID, receipt: "rcpt-2" })).toBeNull();
    expect(requestAttemptStep(withReceipt!, { kind: K.Receipt, ...ID, receipt: "" })).toBeNull();
    expect(requestAttemptStep(ATTEMPTS[S.Reserved], { kind: K.Receipt, ...ID, receipt: "rcpt-1" })).toBeNull();
    const accepted = requestAttemptStep(awaiting, { kind: K.Accept, ...ID, receipt: "" });
    expect(accepted).toEqual({ state: S.Accepted, ...ID, receipt: null });
  });

  test("uncertain keeps an awaiting receipt and drops the empty reserved one", () => {
    const tracked: RequestAttempt = { state: S.Awaiting, ...ID, receipt: "rcpt-1" };
    expect(requestAttemptStep(tracked, { kind: K.Uncertain, ...ID, cause: U.Deadline })).toEqual({
      state: S.Uncertain,
      ...ID,
      cause: U.Deadline,
      receipt: "rcpt-1",
    });
    expect(requestAttemptStep(ATTEMPTS[S.Reserved], { kind: K.Uncertain, ...ID, cause: U.Deadline })).toEqual({
      state: S.Uncertain,
      ...ID,
      cause: U.Deadline,
      receipt: null,
    });
  });
});

describe("durable attempt metadata in request options", () => {
  test.each(REQUEST_ATTEMPT_STATES.map((state) => [state, ATTEMPTS[state]] as const))(
    "%s round-trips through JSON options and keeps existing options",
    (_state, attempt) => {
      const original = {
        [TAKEN_BY]: "turn-1",
        [STEER_NO_INTERRUPT]: true,
        custom: { nested: [1, "two"] },
      };
      const stored = withRequestAttempt(original, attempt);
      expect(original).not.toHaveProperty(REQUEST_ATTEMPT);
      expect(stored[TAKEN_BY]).toBe("turn-1");
      expect(stored[STEER_NO_INTERRUPT]).toBe(true);
      expect(stored.custom).toEqual({ nested: [1, "two"] });
      const roundTripped = JSON.parse(JSON.stringify(stored)) as Record<string, unknown>;
      expect(requestAttempt({ options: roundTripped })).toEqual(attempt);
      if (attempt.state === S.None) {
        expect(roundTripped).not.toHaveProperty(REQUEST_ATTEMPT);
      }
    },
  );

  test("writing none removes only the attempt key", () => {
    const options = withRequestAttempt({ keep: 1 }, ATTEMPTS[S.Reserved]);
    const cleared = withRequestAttempt(options, { state: S.None });
    expect(cleared).toEqual({ keep: 1 });
    expect(options).toHaveProperty(REQUEST_ATTEMPT);
  });

  test("missing metadata reads as none and invalid metadata fails closed", () => {
    expect(requestAttempt({ options: {} })).toEqual({ state: S.None });
    const invalid: readonly unknown[] = [
      "reserved",
      { state: "unknown" },
      { state: S.Reserved, ...ID, owner: "" },
      { state: S.Awaiting, ...ID },
      { state: S.Awaiting, ...ID, receipt: "" },
      { state: S.Accepted, ...ID, receipt: 7 },
      { state: S.Uncertain, ...ID, cause: "nonsense", receipt: null },
      { state: S.Uncertain, ...ID, cause: U.Deadline },
      { state: S.Resolved, ...ID, resolution: "nonsense" },
      null,
    ];
    for (const value of invalid) {
      expect(() => requestAttempt({ options: { [REQUEST_ATTEMPT]: value } })).toThrow("Invalid request attempt metadata");
    }
  });
});

describe("recovery reconciles committed application before unresolved reservations", () => {
  const attempts = REQUEST_ATTEMPT_STATES.map((state) => ATTEMPTS[state]);
  const cases = REQUEST_STATES.flatMap((requestState) => attempts.map((attempt) => [requestState, attempt] as const));
  test.each(cases)("request %s with attempt %j", (state, attempt) => {
    const options = withRequestAttempt({}, attempt);
    const recovered = recoverRequestAttempt({ state, options });
    if (attempt.state === S.None) {
      expect(recovered).toEqual({ state: S.None });
    } else if (state === SessionRequestState.Applied) {
      expect(recovered).toEqual({ state: S.Applied, ...identityOf(attempt) });
    } else if (attempt.state === S.Reserved) {
      expect(recovered).toEqual({ state: S.Uncertain, ...identityOf(attempt), cause: U.Crash, receipt: null });
    } else if (attempt.state === S.Awaiting) {
      expect(recovered).toEqual({ state: S.Uncertain, ...identityOf(attempt), cause: U.Crash, receipt: attempt.receipt });
    } else if (attempt.state === S.Applied) {
      expect(recovered).toEqual({ state: S.Uncertain, ...identityOf(attempt), cause: U.Crash, receipt: null });
    } else {
      expect(recovered).toEqual(attempt);
    }
    expect(recoverRequestAttempt({ state, options: withRequestAttempt(options, recovered) })).toEqual(recovered);
  });

  test("an awaiting reservation's receipt survives crash recovery and stays held", () => {
    const awaiting: RequestAttempt = { state: S.Awaiting, ...ID, receipt: "rcpt-1" };
    const options = withRequestAttempt({ keep: "yes" }, awaiting);
    const recovered = recoverRequestAttempt({ state: SessionRequestState.Queued, options });
    expect(recovered).toEqual({ state: S.Uncertain, ...ID, cause: U.Crash, receipt: "rcpt-1" });
    const next = withRequestAttempt(options, recovered);
    expect(next.keep).toBe("yes");
    expect(requestHasUnresolvedAttempt({ options: next })).toBe(true);
  });
});

describe("attemptUnresolved: only unresolved attempts hold the request", () => {
  test.each(REQUEST_ATTEMPT_STATES.map((state) => [state, ATTEMPTS[state]] as const))("%s", (state, attempt) => {
    const want = state === S.Reserved || state === S.Awaiting || state === S.Accepted || state === S.Uncertain;
    expect(attemptUnresolved(attempt)).toBe(want);
    expect(requestHasUnresolvedAttempt({ options: withRequestAttempt({}, attempt) })).toBe(want);
  });

  test("a released, applied or resolved attempt no longer holds the request", () => {
    const released = requestAttemptStep(ATTEMPTS[S.Awaiting], { kind: K.Release, ...ID });
    expect(requestHasUnresolvedAttempt({ options: withRequestAttempt({}, released!) })).toBe(false);
    const accepted = requestAttemptStep(ATTEMPTS[S.Awaiting], { kind: K.Accept, ...ID });
    expect(requestHasUnresolvedAttempt({ options: withRequestAttempt({}, accepted!) })).toBe(true);
    const applied = requestAttemptStep(accepted!, { kind: K.Apply, ...ID });
    expect(requestHasUnresolvedAttempt({ options: withRequestAttempt({}, applied!) })).toBe(false);
    const resolved = requestAttemptStep(ATTEMPTS[S.Uncertain], { kind: K.Resolve, ...ID, resolution: R.Resent });
    expect(requestHasUnresolvedAttempt({ options: withRequestAttempt({}, resolved!) })).toBe(false);
  });
});
