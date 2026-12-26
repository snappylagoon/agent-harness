import { describe, expect, test } from "bun:test";

import { AiRole, aiMessageFromText } from "@agent-harness/core/Messages";
import { METHODS, toWire } from "@agent-harness/protocol";
import {
  REQUEST_ATTEMPT,
  RequestAttemptState,
  RequestAttemptUncertainty,
  SessionRequestDisposition,
  SessionRequestKind,
  TAKEN_BY,
  newSessionRequest,
  requestEditedAt,
} from "@agent-harness/sessions";
import { queueItemView } from "../../apps/agent-harness-api/src/Adapters";

const plainMessage = (text: string) => JSON.parse(JSON.stringify(aiMessageFromText(AiRole.USER, text, { id: "m-1" }))) as never;

function requestWith(attempt: unknown) {
  const request = newSessionRequest({
    sessionId: "ses-1",
    seq: 2,
    content: plainMessage("uncertain text"),
    authorId: "ann",
    authorKind: "user",
    kind: SessionRequestKind.Steer,
    disposition: SessionRequestDisposition.Inject,
    options: { [TAKEN_BY]: "turn-1", keep: true },
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
  });
  request.options = {
    ...request.options,
    [REQUEST_ATTEMPT]: attempt === null ? undefined : attempt,
  };
  if (attempt === null) delete request.options[REQUEST_ATTEMPT];
  return request;
}

function attemptOf(requestId: string, state: string, extra: Record<string, unknown> = {}) {
  return {
    state,
    sessionId: "ses-1",
    requestId,
    turnId: "turn-1",
    attemptId: "att-1",
    owner: "internal-owner",
    receipt: "internal-receipt",
    ...extra,
  };
}

describe("the queue delivery projection", () => {
  test("projects an uncertain attempt without its internal owner or receipt", () => {
    const request = requestWith({});
    request.options[REQUEST_ATTEMPT] = attemptOf(request.id, RequestAttemptState.Uncertain, {
      cause: RequestAttemptUncertainty.AmbiguousWrite,
    });
    const view = queueItemView(request, null, "ann");
    expect(view["delivery"]).toEqual({ state: "uncertain", attemptId: "att-1", cause: "ambiguous_write" });
    expect(JSON.stringify(view)).not.toContain("internal-owner");
    expect(JSON.stringify(view)).not.toContain("internal-receipt");
    const wire = toWire(METHODS["turns.queue.list"].result, JSON.parse(JSON.stringify({ items: [view], nextCursor: null, depth: 1 })));
    const parsed = METHODS["turns.queue.list"].result.safeParse(wire);
    expect(parsed.success ? [] : parsed.error.issues).toEqual([]);
    if (parsed.success) {
      const item = (parsed.data as { items: { delivery: unknown; edited_at: unknown }[] }).items[0]!;
      expect(item.delivery).toEqual({ state: "uncertain", attempt_id: "att-1", cause: "ambiguous_write" });
    }
    expect(requestEditedAt(request)).toBeNull();
  });

  test.each([
    ["reserved", RequestAttemptState.Reserved],
    ["awaiting", RequestAttemptState.Awaiting],
    ["accepted", RequestAttemptState.Accepted],
  ])("shows a %s attempt with no cause", (state) => {
    const request = requestWith({});
    request.options[REQUEST_ATTEMPT] = attemptOf(request.id, state, { receipt: null });
    expect(queueItemView(request, null, "ann")["delivery"]).toEqual({ state, attemptId: "att-1", cause: null });
  });

  test.each([
    ["none", RequestAttemptState.None],
    ["applied", RequestAttemptState.Applied],
    ["resolved", RequestAttemptState.Resolved],
  ])("hides a %s attempt", (_name, state) => {
    const request = requestWith({});
    request.options[REQUEST_ATTEMPT] = attemptOf(request.id, state, state === RequestAttemptState.Resolved ? { resolution: "dismissed" } : {});
    expect(queueItemView(request, null, "ann")["delivery"]).toBeNull();
  });

  test("marks malformed attempt metadata as invalid rather than exposing it", () => {
    const request = newSessionRequest({
      sessionId: "ses-1",
      seq: 1,
      content: plainMessage("bad"),
      authorId: "ann",
      authorKind: "user",
      options: { [REQUEST_ATTEMPT]: "broken" },
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
    });
    expect(queueItemView(request, null, "ann")["delivery"]).toEqual({ state: "invalid", attemptId: null, cause: null });
  });
});
