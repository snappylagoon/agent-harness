import { describe, expect, test } from "bun:test";

import { AiAgentEventKind } from "@agent-harness/agent";
import { IssueActorKind } from "@agent-harness/core";
import { EventActorKind, EventType } from "@agent-harness/event-bus";
import { SessionEventKind } from "@agent-harness/sessions";

// The event-bus package keeps its own copy of the strings it shares with the engine's event kinds (so the app can import it without the agent
// package); this is the check that the copies agree.
describe("EventType against the engine's event kinds", () => {
  test.each([
    ["SessionCreated", EventType.SessionCreated, SessionEventKind.SessionCreated],
    ["TurnStarted", EventType.TurnStarted, AiAgentEventKind.TurnStarted],
    ["TurnEnded", EventType.TurnEnded, AiAgentEventKind.TurnEnded],
    ["JobStarted", EventType.JobStarted, AiAgentEventKind.JobStarted],
  ])("%s", (_name, bus, engine) => {
    expect(bus).toBe(engine);
  });
});

describe("EventActorKind against the engine's actor kinds", () => {
  test.each([
    ["Person", EventActorKind.Person, IssueActorKind.Person],
    ["Agent", EventActorKind.Agent, IssueActorKind.Agent],
  ])("%s", (_name, bus, engine) => {
    expect(bus).toBe(engine);
  });
});
