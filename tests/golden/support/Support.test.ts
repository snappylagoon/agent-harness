import { describe, expect, test } from "bun:test";

import { AiAgentEventKind } from "@agent-harness/agent/events/Kinds";
import { OperationsSettingsSchema } from "@agent-harness/agent/records/Settings";
import { SessionEventKind } from "@agent-harness/sessions/Events";

import { allowList, matchAllow, unusedEntries } from "./AllowList";
import type { AllowEntry } from "./AllowList";
import { defineManifest, isLaneAlone } from "./Manifest";
import { PLUGIN_EVENTS, PLUGIN_EVENT_NAMES, collectPluginEvents } from "./PluginEvents";
import { BEDROCK_MODELS, operationsSettings } from "./Settings";

const base = { id: "G01", tier: "live", cost: "dollar" } as const;

describe("defineManifest", () => {
  const bad: [string, Record<string, unknown>][] = [
    ["an unknown event kind", { events: [{ kind: "nope.nope", min: 1 }] }],
    ["an unknown operation id", { runs: [{ operation: "title.nope", status: "ok", min: 1 }] }],
    ["an unknown run status", { runs: [{ operation: "title.generate", status: "meh", min: 1 }] }],
    ["an unknown plugin event", { pluginEvents: [{ name: "x/y", min: 1 }] }],
    ["an unknown forbidden kind", { forbidden: ["nope.nope"] }],
    ["a negative min", { events: [{ kind: AiAgentEventKind.TurnEnded, min: -1 }] }],
    ["a bad id", { id: "first" }],
    ["a bad lane", { lane: "sideways" }],
  ];
  test.each(bad)("throws on %s", (_name, extra) => {
    expect(() => defineManifest({ ...base, ...extra } as never)).toThrow();
  });

  test("accepts known kinds of both layers, and defaults the lane to parallel", () => {
    const manifest = defineManifest({
      ...base,
      events: [
        { kind: AiAgentEventKind.TurnEnded, min: 1 },
        { kind: SessionEventKind.SessionCreated, min: 1 },
      ],
      runs: [{ operation: "title.generate", status: "ok", min: 1 }],
      pluginEvents: [{ name: PLUGIN_EVENTS.McpChanged, min: 1 }],
    });
    expect(manifest.lane).toBe("parallel");
    expect(isLaneAlone(manifest)).toBe(false);
    expect(isLaneAlone(defineManifest({ ...base, lane: "alone" }))).toBe(true);
  });
});

describe("allow-list", () => {
  const entry: AllowEntry = { kind: AiAgentEventKind.TurnEnded, field: "state", value: "cancelled", session: "s1", turn: 4, reason: "cancelled on purpose" };
  const cases: [string, { kind: string; session: string; turn?: number; data?: Record<string, unknown> }, boolean][] = [
    ["the same kind, field, session and turn", { kind: entry.kind, session: "s1", turn: 4, data: { state: "cancelled" } }, true],
    ["another value", { kind: entry.kind, session: "s1", turn: 4, data: { state: "final_answer" } }, false],
    ["another turn", { kind: entry.kind, session: "s1", turn: 3, data: { state: "cancelled" } }, false],
    ["another session", { kind: entry.kind, session: "s2", turn: 4, data: { state: "cancelled" } }, false],
    ["another kind", { kind: AiAgentEventKind.TurnStarted, session: "s1", turn: 4, data: { state: "cancelled" } }, false],
  ];
  test.each(cases)("%s", (_name, finding, expected) => {
    const slots = allowList([entry]);
    expect(matchAllow(slots, finding)).toBe(expected);
    expect(unusedEntries(slots)).toHaveLength(expected ? 0 : 1);
  });

  test("requires a reason", () => {
    expect(() => allowList([{ ...entry, reason: " " }])).toThrow();
  });
});

describe("collectPluginEvents", () => {
  function fakeBus() {
    const handlers = new Map<string, Set<(...args: unknown[]) => void>>();
    return {
      on(name: string, fn: (...args: unknown[]) => void) {
        const set = handlers.get(name) ?? new Set();
        set.add(fn);
        handlers.set(name, set);
        return () => void set.delete(fn);
      },
      emit(name: string, ...args: unknown[]) {
        for (const fn of handlers.get(name) ?? []) {
          fn(...args);
        }
      },
    };
  }

  test("collects the plugin names in order, counts them, and stops after dispose", () => {
    const bus = fakeBus();
    const collector = collectPluginEvents(bus);
    bus.emit(PLUGIN_EVENTS.McpChanged);
    bus.emit(PLUGIN_EVENTS.McpWarned, { id: "fx", message: "x" });
    bus.emit("registry/changed");
    bus.emit(PLUGIN_EVENTS.McpChanged);
    expect(collector.events.map((event) => event.name)).toEqual([PLUGIN_EVENTS.McpChanged, PLUGIN_EVENTS.McpWarned, PLUGIN_EVENTS.McpChanged]);
    expect(collector.count(PLUGIN_EVENTS.McpChanged)).toBe(2);
    collector.dispose();
    bus.emit(PLUGIN_EVENTS.McpChanged);
    expect(collector.count(PLUGIN_EVENTS.McpChanged)).toBe(2);
    expect(PLUGIN_EVENT_NAMES).toHaveLength(5);
  });
});

describe("operationsSettings", () => {
  const shapes: [string, readonly string[], (settings: Record<string, any>) => unknown, unknown][] = [
    ["decisions chain", ["decisions"], (s) => s.decisions.executors.map((e: { endpoint: string }) => e.endpoint), ["decision", "chat"]],
    ["decision model", ["permission"], (s) => s.permission.executors[0].model, BEDROCK_MODELS.Haiku55],
    ["embedder", ["memory"], (s) => s.memory.operations.recall.executors[0].model, BEDROCK_MODELS.TitanV2],
    ["compaction threshold", ["compaction"], (s) => s.compaction.options.summarize_over_tokens, 2000],
    ["only the named aspects", ["title"], (s) => Object.keys(s), ["title"]],
  ];
  test.each(shapes)("%s", (_name, aspects, pick, expected) => {
    expect(pick(operationsSettings(aspects as never) as never)).toEqual(expected);
  });

  test("all seven aspects pass the real settings schema", () => {
    expect(OperationsSettingsSchema.safeParse(operationsSettings()).success).toBe(true);
  });
});
