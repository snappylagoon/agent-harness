import { describe, expect, spyOn, test } from "bun:test";

import { AiMessageSchema, AiRole, aiMessageFromText } from "@agent-harness/core/Messages";
import { validatedJson } from "../../packages/storage/src/orm/mikro/Types";

// A stored message is read back many times (every model step reads the turn again). A column with `cached` parses a
// stored text once; a repeated read of the same text returns the parsed value without a second full parse. A text
// that fails the schema is never cached, so data from outside is still refused each time.
const NO_PLATFORM = undefined as never;
function reader(options: { readonly cached?: boolean } = {}) {
  const column = new (validatedJson(AiMessageSchema, options))();
  const spy = spyOn(AiMessageSchema, "parse");
  return { read: (text: string) => column.convertToJSValue(text, NO_PLATFORM), parses: () => spy.mock.calls.length, done: () => spy.mockRestore() };
}

const stored = JSON.stringify(aiMessageFromText(AiRole.ASSISTANT, "hello"));

describe("the read back of a stored message", () => {
  test.each([
    ["cached", true, 1],
    ["not cached", false, 3],
  ])("%s: three reads of one row parse %s time(s)", (_name, cached, expected) => {
    const r = reader({ cached });
    try {
      r.read(stored);
      r.read(stored);
      r.read(stored);
      expect(r.parses()).toBe(expected);
    } finally {
      r.done();
    }
  });

  test("the cached value equals the full parse", () => {
    const r = reader({ cached: true });
    try {
      r.read(stored);
      expect(r.read(stored)).toEqual(AiMessageSchema.parse(JSON.parse(stored)));
    } finally {
      r.done();
    }
  });

  test("an invalid text is refused on every read", () => {
    const r = reader({ cached: true });
    try {
      const bad = JSON.stringify({ role: "nope" });
      expect(() => r.read(bad)).toThrow();
      expect(() => r.read(bad)).toThrow();
      expect(r.parses()).toBe(2);
    } finally {
      r.done();
    }
  });
});
