import { describe, expect, test } from "bun:test";

import { LEAN_OUTPUT_CHARS, transcriptTurnView } from "../../apps/agent-harness-api/src/Adapters";

import { AGENT_START } from "@agent-harness/core";
import { viewOfTranscript } from "../../apps/agent-harness-app/src/feed/TurnView";
import { assignmentsOf } from "../../apps/agent-harness-app/src/features/subagents/Rows";

const part = (toolUseId: string, output: string, isError = false) => ({ kind: "tool_result", toolUseId, output, isError });
const call = (toolUseId: string, result: unknown, error: unknown = null) => ({ turnId: "t", callId: `c-${toolUseId}`, toolUseId, state: "succeeded", call: { name: "bash", result, error } });
const turnOf = (parts: ReturnType<typeof part>[], calls: ReturnType<typeof call>[]) =>
  ({ turn: { id: "t" }, messages: [{ id: "m", turnId: "t", sequence: 0, message: { id: null, role: { sent: true, value: "tool" }, content: parts } }], toolCalls: calls, separators: [] }) as never;
const view = (turn: never, lean: boolean) => transcriptTurnView(turn, { lean }) as unknown as { messages: { message: { content: Record<string, unknown>[] } }[]; toolCalls: { call: { result: unknown } }[] };
const long = "y".repeat(LEAN_OUTPUT_CHARS + 500);

describe("a lean transcript read", () => {
  test.each([1, 2, 5, 10])("restores successful launches from %i entries in input order", count => {
    const agents = Array.from({ length: count }, (_, i) => ({ agent: "builder", name: `QA-${i}`, task: `Task ${i}` }));
    const failed = count >= 5 ? 1 : -1;
    const output = agents.map((_, i) => i === failed ? long : `Started job j_${i} for agent_builder. Its session is s_${i}. It runs in the background`).join("\n");
    const stored = call("u", { output, isError: false });
    const input = { agents };
    const tool = { ...stored, call: { ...stored.call, name: AGENT_START, input } };
    const turn = transcriptTurnView({
      turn: { id: "t", state: "final_answer" }, toolCalls: [tool], separators: [],
      messages: [
        { id: "a", sequence: 0, message: { role: { sent: true, value: "assistant" }, content: [{ kind: "tool_use", toolUseId: "u", name: AGENT_START, input }] } },
        { id: "b", sequence: 1, message: { role: { sent: true, value: "tool" }, content: [part("u", output)] } },
      ],
    } as never, { lean: true });
    const messages = turn.messages.map(one => ({ ...one, message: { ...one.message, role: one.message.role.value } }));
    const rows = assignmentsOf(viewOfTranscript({ ...turn, messages } as never));
    expect(rows.map(r => [r.jobId, r.sessionId, r.name, r.task])).toEqual(
      agents.flatMap((agent, i) => i === failed ? [] : [[`j_${i}`, `s_${i}`, agent.name, agent.task]]),
    );
  });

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
