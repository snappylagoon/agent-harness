import { afterEach, describe, expect, test } from "bun:test";

import { DRAFT, PendingEventKind as E, PendingSessionKind as K, dispatchPending, isPending, reducePending, resetPending } from "@agent-harness/app/features/chat/PendingSession";
import type { PendingEvent, PendingState } from "@agent-harness/app/features/chat/PendingSession";
import { SendStep } from "@agent-harness/app/features/chat/SendSteps";

// The transition table of the optimistic first message (PendingSession.ts): draft -> creating -> live | failed.

afterEach(resetPending);

const creating = (step: SendStep = SendStep.Create): PendingState => ({ kind: K.Creating, sessionId: "s1", text: "hi", fileNames: [], step });
const failed = (step: SendStep = SendStep.Start): PendingState => ({ kind: K.Failed, sessionId: "s1", text: "hi", fileNames: [], step, error: "boom" });
const submit: PendingEvent = { kind: E.Submit, sessionId: "s1", text: "hi", fileNames: [] };

const table: readonly { readonly name: string; readonly from: PendingState; readonly event: PendingEvent; readonly to: PendingState | string }[] = [
  { name: "submit from draft", from: DRAFT, event: submit, to: creating() },
  { name: "a second submit while creating is ignored", from: creating(), event: { ...submit, text: "other" }, to: creating() },
  { name: "progress moves the step", from: creating(), event: { kind: E.Progress, sessionId: "s1", step: SendStep.Start }, to: creating(SendStep.Start) },
  { name: "started makes it live", from: creating(SendStep.Start), event: { kind: E.Started, sessionId: "s1" }, to: { kind: K.Live, sessionId: "s1" } },
  { name: "failure keeps the text and the step", from: creating(SendStep.Start), event: { kind: E.Failed, sessionId: "s1", error: "boom" }, to: failed() },
  { name: "retry resumes at the failed step", from: failed(SendStep.Attach), event: { kind: E.Retry, sessionId: "s1" }, to: creating(SendStep.Attach) },
  { name: "discard goes back to draft", from: failed(), event: { kind: E.Discard, sessionId: "s1" }, to: DRAFT },
  { name: "discard while creating is ignored", from: creating(), event: { kind: E.Discard, sessionId: "s1" }, to: creating() },
  { name: "the session deleted ends it", from: creating(), event: { kind: E.Deleted, sessionId: "s1" }, to: DRAFT },
  { name: "a stale started of another id is ignored", from: creating(), event: { kind: E.Started, sessionId: "s2" }, to: creating() },
  { name: "a late failure after live is ignored", from: { kind: K.Live, sessionId: "s1" }, event: { kind: E.Failed, sessionId: "s1", error: "late" }, to: { kind: K.Live, sessionId: "s1" } },
  { name: "a late started after a failure is ignored", from: failed(), event: { kind: E.Started, sessionId: "s1" }, to: failed() },
  { name: "retry from draft is ignored", from: DRAFT, event: { kind: E.Retry, sessionId: "s1" }, to: DRAFT },
];

describe("the pending session machine", () => {
  test.each(table)("$name", ({ from, event, to }) => {
    expect(reducePending(from, event)).toEqual(to as PendingState);
  });

  test("the store keeps creating and failed entries, and drops draft and live", () => {
    dispatchPending(submit);
    expect(isPending("s1")).toBe(true);
    dispatchPending({ kind: E.Failed, sessionId: "s1", error: "x" });
    expect(isPending("s1")).toBe(true);
    dispatchPending({ kind: E.Retry, sessionId: "s1" });
    dispatchPending({ kind: E.Started, sessionId: "s1" });
    expect(isPending("s1")).toBe(false);
  });
});
