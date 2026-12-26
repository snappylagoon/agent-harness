import { expect, test } from "bun:test";
import {
  EventType, assignmentEventTypeOf, fromWire, parseAssignmentFact, toWire,
  type BusEvent,
} from "@agent-harness/event-bus";

const data = { session_id: "child", parent_session_id: "lead", job_id: "job", status: "running" };

test.each([
  [EventType.AssignmentStarted, EventType.AssignmentStarted],
  [EventType.DelegateStarted, EventType.AssignmentStarted],
  [EventType.AssignmentFinished, EventType.AssignmentFinished],
  [EventType.DelegateFinished, EventType.AssignmentFinished],
])("%s is read as %s without changing replay identity", (type, canonicalType) => {
  const event: BusEvent = { seq: 42, id: "event", type, source: "storage", subject: "child", time: "2026-12-26T00:00:00.000Z", data };
  const replay = fromWire(toWire(event));
  expect(replay).toEqual(event);
  expect(parseAssignmentFact(replay.type, replay.data)).toEqual({ type: canonicalType, data });
  expect(assignmentEventTypeOf(canonicalType)).toBe(canonicalType);
  expect(fromWire(toWire(replay))).toEqual(replay);
});

test.each(["succeeded", "failed", "canceled", "lost"])("finished preserves the %s execution outcome", (status) => {
  expect(parseAssignmentFact(EventType.AssignmentFinished, { ...data, status })).toEqual({ type: EventType.AssignmentFinished, data: { ...data, status } });
});

test.each([
  ["null", null],
  ["an array", []],
  ["blank session_id", { ...data, session_id: " " }],
  ["missing parent_session_id", { ...data, parent_session_id: undefined }],
  ["numeric job_id", { ...data, job_id: 1 }],
  ["null status", { ...data, status: null }],
])("malformed assignment data: %s is ignored", (_name, input) => {
  expect(parseAssignmentFact(EventType.AssignmentStarted, input)).toBeNull();
});

test("other events remain outside the assignment contract", () => {
  expect(assignmentEventTypeOf(EventType.JobStarted)).toBeNull();
  expect(parseAssignmentFact(EventType.JobStarted, data)).toBeNull();
});
