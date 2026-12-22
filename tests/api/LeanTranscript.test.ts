import { describe, expect, test } from "bun:test";

import { LEAN_OUTPUT_CHARS, transcriptTurnView } from "../../apps/agent-harness-api/src/Adapters";

const part = (toolUseId: string, output: string, isError = false) => ({ kind: "tool_result", toolUseId, output, isError });
const call = (toolUseId: string, result: unknown, error: unknown = null) => ({ turnId: "t", callId: `c-${toolUseId}`, toolUseId, state: "succeeded", call: { name: "bash", result, error } });
const turnOf = (parts: ReturnType<typeof part>[], calls: ReturnType<typeof call>[]) =>
  ({ turn: { id: "t" }, messages: [{ id: "m", turnId: "t", sequence: 0, message: { id: null, role: { sent: true, value: "tool" }, content: parts } }], toolCalls: calls, separators: [] }) as never;
const view = (turn: never, lean: boolean) => transcriptTurnView(turn, { lean }) as unknown as { messages: { message: { content: Record<string, unknown>[] } }[]; toolCalls: { call: { result: unknown } }[] };
const long = "y".repeat(LEAN_OUTPUT_CHARS + 500);

describe("a lean transcript read", () => {
  test("clips a long tool result and says how big it was", () => {
    const [clip] = view(turnOf([part("u1", long)], [call("u1", { output: long, isError: false })]), true).messages[0]!.message.content;
    expect(clip).toMatchObject({ output: long.slice(0, LEAN_OUTPUT_CHARS), outputBytes: long.length });
  });

  test("keeps a short result whole, with no size", () => {
    const [kept] = view(turnOf([part("u1", "ok")], [call("u1", { output: "ok", isError: false })]), true).messages[0]!.message.content;
    expect(kept).toEqual(part("u1", "ok"));
  });

  test.each([
    ["the same result", { output: long, isError: false }, null, null],
    ["a result that differs", { output: "other", isError: false }, null, { output: "other", isError: false }],
    ["a result with an error flag the message lacks", { output: long, isError: true }, null, { output: long, isError: true }],
    ["a call with an error", { output: long, isError: false }, { message: "boom" }, { output: long, isError: false }],
  ])("the call copy: %s", (_name, result, error, expected) => {
    expect(view(turnOf([part("u1", long)], [call("u1", result, error)]), true).toolCalls[0]!.call.result).toEqual(expected);
  });

  test("a result with no tool message keeps its copy", () => {
    expect(view(turnOf([], [call("u1", { output: "x", isError: false })]), true).toolCalls[0]!.call.result).toEqual({ output: "x", isError: false });
  });

  test("does not cut a surrogate pair in two", () => {
    const text = "a".repeat(LEAN_OUTPUT_CHARS - 1) + "\u{1F600}tail";
    const [clip] = view(turnOf([part("u1", text)], []), true).messages[0]!.message.content;
    expect((clip as { output: string }).output).toBe("a".repeat(LEAN_OUTPUT_CHARS - 1));
  });

  test("a read that is not lean changes nothing", () => {
    const out = view(turnOf([part("u1", long)], [call("u1", { output: long, isError: false })]), false);
    expect(out.messages[0]!.message.content[0]).toEqual(part("u1", long));
    expect(out.toolCalls[0]!.call.result).toEqual({ output: long, isError: false });
  });
});
