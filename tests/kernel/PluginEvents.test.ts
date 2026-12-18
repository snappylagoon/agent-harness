import { describe, expect, test } from "bun:test";

import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { checkPluginEventType, matchTopic } from "@agent-harness/event-bus";
import { CapabilityDeniedError, PluginCapability, pluginEventsView, topicCovers } from "@agent-harness/kernel";
import type { IEventsService, PluginCapabilityName } from "@agent-harness/kernel";

type Calls = { publish: string[]; subscribe: string[][] };
function fake(): { service: IEventsService; calls: Calls } {
  const calls: Calls = { publish: [], subscribe: [] };
  return {
    calls,
    service: {
      publish: async (_plugin, type) => {
        calls.publish.push(type);
      },
      subscribe: (_plugin, topics) => {
        calls.subscribe.push([...topics]);
        return () => undefined;
      },
    },
  };
}

const Pub = PluginCapability.EventsPublish;
const Sub = PluginCapability.EventsSubscribe;
const GRANTED_TOPICS = ["turn.*", "session.**"];

type State = "not declared" | "declared not granted" | "granted";
const effectiveOf = (state: State): PluginCapabilityName[] => (state === "granted" ? [Pub, Sub] : []);
const topicsOf = (state: State): string[] => (state === "granted" ? GRANTED_TOPICS : []);

function view(state: State) {
  const { service, calls } = fake();
  const denied: string[] = [];
  const facade = pluginEventsView(service, {
    pluginId: "notes",
    effective: effectiveOf(state),
    grantedTopics: () => topicsOf(state),
    onDenied: (_p, cap) => denied.push(cap),
  });
  return { facade, calls, denied };
}

describe("events publish", () => {
  const rows: Array<[State, string, "ok" | "capability" | "refused"]> = [
    ["not declared", "plugin.notes.saved", "capability"],
    ["declared not granted", "plugin.notes.saved", "capability"],
    ["granted", "plugin.notes.saved", "ok"],
    ["granted", "plugin.other.saved", "refused"],
    ["granted", "plugin.notes.items.create", "refused"],
  ];
  for (const [state, type, outcome] of rows) {
    test(`${state} publishes ${type}: ${outcome}`, async () => {
      const { facade, calls, denied } = view(state);
      const run = facade.publish(type, {});
      if (outcome === "ok") {
        await run;
        expect(calls.publish).toEqual([type]);
        return;
      }
      const error = await run.catch((e: unknown) => e);
      expect(error).toBeInstanceOf(Error);
      expect(calls.publish).toEqual([]);
      if (outcome === "capability") {
        expect((error as CapabilityDeniedError).code).toBe(AiErrorCode.CapabilityDenied);
        expect(denied).toEqual([Pub]);
      } else {
        expect((error as Error).message).toContain("notes");
        expect(denied).toEqual([]);
      }
    });
  }
});

describe("events subscribe", () => {
  const rows: Array<[State, string, boolean]> = [
    ["not declared", "turn.*", false],
    ["declared not granted", "turn.*", false],
    ["granted", "turn.*", true],
    ["granted", "turn.ended", true],
    ["granted", "session.turn.ended", true],
    ["granted", "session.**", true],
    ["granted", "turn.**", false],
    ["granted", "**", false],
    ["granted", "*.ended", false],
    ["granted", "approval.asked", false],
  ];
  for (const [state, topic, ok] of rows) {
    test(`${state} subscribes ${topic}: ${ok ? "ok" : "denied"}`, () => {
      const { facade, calls, denied } = view(state);
      if (ok) {
        facade.subscribe([topic], () => undefined);
        expect(calls.subscribe).toEqual([[topic]]);
        return;
      }
      let error: unknown;
      try {
        facade.subscribe([topic], () => undefined);
      } catch (e) {
        error = e;
      }
      expect((error as CapabilityDeniedError).code).toBe(AiErrorCode.CapabilityDenied);
      expect(denied).toEqual([Sub]);
      expect(calls.subscribe).toEqual([]);
    });
  }

  test("a malformed topic is refused without a capability error", () => {
    const { facade, calls } = view("granted");
    expect(() => facade.subscribe(["turn..x"], () => undefined)).toThrow(/empty segment/);
    expect(calls.subscribe).toEqual([]);
  });
});

describe("kernel copies agree with the event bus", () => {
  test("publish rules match checkPluginEventType", async () => {
    const types = ["plugin.notes.a", "plugin.notes", "plugin.x.a", "plugin.notes.a.create", "plugin.notes.*", "plugin.notes..a"];
    for (const type of types) {
      const { facade } = view("granted");
      const refused = await facade.publish(type, {}).then(() => false, () => true);
      expect(refused).toBe(!checkPluginEventType("notes", type).ok);
    }
  });

  test("topicCovers implies matchTopic on sample types", () => {
    const samples = ["turn.ended", "turn.a.b", "session.x", "session.x.y"];
    for (const [grant, request] of [["turn.*", "turn.ended"], ["session.**", "session.x.*"]] as const) {
      expect(topicCovers(grant, request)).toBe(true);
      for (const type of samples) {
        if (matchTopic(request, type)) {
          expect(matchTopic(grant, type)).toBe(true);
        }
      }
    }
  });
});
