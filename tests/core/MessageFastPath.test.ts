import { describe, expect, spyOn, test } from "bun:test";

import { AiCallerSchema } from "@agent-harness/core/Caller";
import { AiMessageSchema, AiRole, aiMessageFromText, aiMessageWithCaller, aiMessageWithId } from "@agent-harness/core/Messages";

// The id and the caller of a message are fields of their own: a change of one of them parses that field only. The
// message was parsed already, and the model step of an agent changes these two fields of every message it makes.
function fullParses<T>(work: () => T): { readonly result: T; readonly parses: number } {
  const spy = spyOn(AiMessageSchema, "parse");
  try {
    const result = work();
    return { result, parses: spy.mock.calls.length };
  } finally {
    spy.mockRestore();
  }
}

const message = aiMessageFromText(AiRole.ASSISTANT, "hello");
const caller = { id: "u1", name: null, kind: "service" } as const;

describe("a change of the id or of the caller of a message", () => {
  test.each([
    ["the id", (m: typeof message) => aiMessageWithId(m, "m-1"), { ...message, id: "m-1" }],
    ["the caller", (m: typeof message) => aiMessageWithCaller(m, caller), { ...message, caller: AiCallerSchema.parse(caller) }],
    ["the caller, cleared", (m: typeof message) => aiMessageWithCaller(aiMessageWithCaller(m, caller), null), { ...message, caller: null }],
  ])("%s: no full parse, same message as the full parse", (_name, change, expected) => {
    const { result, parses } = fullParses(() => change(message));
    expect(parses).toBe(0);
    expect(result).toEqual(AiMessageSchema.parse(expected));
    expect(Object.isFrozen(result)).toBe(true);
    expect(result.content).toBe(message.content);
  });

  test.each([
    ["an empty id", () => aiMessageWithId(message, "")],
    ["a caller without an id", () => aiMessageWithCaller(message, { id: "", name: null, kind: "user" })],
  ])("%s is refused", (_name, change) => {
    expect(change).toThrow();
  });
});
