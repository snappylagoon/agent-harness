import { describe, expect, test } from "bun:test";
import { z } from "zod";

import { fromWire, toCamel, toSnake, toWire } from "@agent-harness/protocol/case/Case";
import { METHOD_LIST } from "@agent-harness/protocol/methods/index";
import { FeedLine } from "@agent-harness/protocol/ws/Feed";
import { Pricing, SettingsObject } from "@agent-harness/protocol/wire/Views";

import { samples } from "./Sample";

const schemasOf = METHOD_LIST.flatMap((method) => [
  { name: `${method.method} params`, schema: method.params },
  { name: `${method.method} result`, schema: method.result },
  ...(method.stream === undefined ? [] : [{ name: `${method.method} event`, schema: method.stream.event }]),
]);

describe("round trip over every method", () => {
  test.each(schemasOf.map((entry) => [entry.name, entry.schema] as const))("%s: a generated sample survives fromWire then toWire", (_name, schema) => {
    for (const wire of samples(schema)) {
      expect(schema.safeParse(wire).success).toBe(true);
      const sdk = fromWire(schema, wire);
      expect(toWire(schema, sdk)).toEqual(wire);
    }
  });
});

describe("the rule", () => {
  const cases: readonly (readonly [wire: string, sdk: string])[] = [
    ["session_id", "sessionId"],
    ["next_cursor", "nextCursor"],
    ["id", "id"],
  ];
  test.each(cases)("%s and %s map both ways", (wire, sdk) => {
    expect(toCamel(wire)).toBe(sdk);
    expect(toSnake(sdk)).toBe(wire);
  });

  test("a key with a digit comes back through the schema", () => {
    const wire = { prompt: "1", input_cache_write_1h: "2", overrides: [] };
    expect(fromWire(Pricing, wire)).toEqual({ prompt: "1", inputCacheWrite1h: "2", overrides: [] });
    expect(toWire(Pricing, fromWire(Pricing, wire))).toEqual(wire);
  });

  test("toWire accepts a key that is already in wire spelling", () => {
    expect(toWire(z.object({ session_id: z.string() }), { session_id: "s" })).toEqual({ session_id: "s" });
  });
});

describe("what is never converted", () => {
  const schema = z.object({
    session_id: z.string(),
    labels: z.record(z.string(), z.string()),
    input: z.record(z.string(), z.unknown()),
    details: z.unknown(),
    settings: SettingsObject,
    items: z.array(z.object({ turn_id: z.string() })),
  });
  const wire = {
    session_id: "s",
    labels: { team_name: "a" },
    input: { file_path: "x", nested_key: { deep_key: 1 } },
    details: { max_bytes: 1 },
    settings: { agent: { budget: { maxSteps: 3 } }, toolNames: { read_file: true } },
    items: [{ turn_id: "t" }],
  };
  const sdk = fromWire(schema, wire) as Record<string, unknown>;

  test("an open map keeps its keys: labels, a tool input, details", () => {
    expect(sdk["labels"]).toEqual(wire.labels);
    expect(sdk["input"]).toEqual(wire.input);
    expect(sdk["details"]).toEqual(wire.details);
  });

  test("settings (E1) keep their own spelling, and the rest of the object is converted", () => {
    expect(sdk["settings"]).toEqual(wire.settings);
    expect(sdk["sessionId"]).toBe("s");
    expect(sdk["items"]).toEqual([{ turnId: "t" }]);
  });

  test("a feed line (E2) is not touched, either way", () => {
    const line = { v: 1, c: "commit", e: { id: "t:1", kind: "turn.started", seq: 1, turnId: "t", agentId: "a", step: 1 } };
    expect(FeedLine.safeParse(line).success).toBe(true);
    expect(fromWire(FeedLine, line)).toEqual(line);
    expect(toWire(FeedLine, line)).toEqual(line);
  });
});
