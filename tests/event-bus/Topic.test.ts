import { describe, expect, it } from "bun:test";
import { EventType, externalEventType, matchesAny, matchTopic } from "../../packages/event-bus/src";

describe("matchTopic", () => {
  const cases: [string, string, boolean][] = [
    [EventType.AssignmentStarted, EventType.DelegateStarted, true],
    [EventType.DelegateFinished, EventType.AssignmentFinished, true],
    ["assignment.*", EventType.DelegateFinished, true],
    ["delegate.**", EventType.AssignmentStarted, true],
    [EventType.AssignmentFinished, EventType.DelegateStarted, false],
    ["assignment.*", "delegate.unknown", false],
    ["session.created", "session.created", true],
    ["session.created", "session.updated", false],
    ["session.*", "session.created", true],
    ["session.*", "session.turn.ended", false],
    ["*.failed", "job.failed", true],
    ["*.failed", "turn.failed", true],
    ["*.failed", "session.turn.failed", false],
    ["session.**", "session.turn.ended", true],
    ["session.**", "session.created", true],
    ["session.**", "session", false],
    ["session.**", "job.started", false],
    ["**", "session.turn.ended", true],
    ["**", "memory", true],
    ["session.turn.ended", "session.turn", false],
    ["session.turn", "session.turn.ended", false],
  ];
  it.each(cases)("%s vs %s is %s", (pattern, type, expected) => {
    expect(matchTopic(pattern, type)).toBe(expected);
  });

  it("an empty filter matches nothing, any pattern in the list is enough", () => {
    expect(matchesAny([], EventType.SessionCreated)).toBe(false);
    expect(matchesAny(["job.*", "session.**"], EventType.SessionCreated)).toBe(true);
  });
});

describe("EventType", () => {
  it("every type is dotted lower snake_case", () => {
    for (const type of Object.values(EventType)) {
      expect(type).toMatch(/^[a-z][a-z_]*(\.[a-z][a-z_]*)+$/);
    }
  });

  it("builds the inbound webhook type", () => {
    expect(externalEventType("github")).toBe("external.github.received");
  });
});
