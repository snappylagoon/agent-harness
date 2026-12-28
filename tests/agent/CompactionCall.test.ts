import { describe, expect, test } from "bun:test";

import { AiRole, aiMessageFromText } from "@agent-harness/core/Messages";
import type { AiMessage } from "@agent-harness/core/Messages";
import { compactBlock } from "@agent-harness/agent/operations/CompactionCall";
import type { CompactionTurn } from "@agent-harness/agent/operations/CompactionCall";
import type { StandaloneRun } from "@agent-harness/agent/operations/Standalone";
import { ScriptedGenerator, answer, chatSaid } from "./EngineSupport";

const said = (id: string, text: string): AiMessage => aiMessageFromText(AiRole.USER, text, { id });
const heard = (id: string, text: string): AiMessage => aiMessageFromText(AiRole.ASSISTANT, text, { id });
const turn = (n: number, middle = "working", summary: string | null = null): CompactionTurn => ({
  messages: [said(`u${n}`, `ask ${n}`), heard(`m${n}`, middle), heard(`a${n}`, `done ${n}`)],
  summary,
});
const reply = (summary: string): ReturnType<typeof answer> => answer(JSON.stringify({ summary, left_out: "", keep_messages: [] }));
const memory = (statement: string, day: number) => ({ kind: "fact", statement, createdAt: new Date(Date.UTC(2026, 0, day)) });

const run = (client: ScriptedGenerator, more: Partial<StandaloneRun> = {}): StandaloneRun => ({
  sessionId: "s",
  timelineId: "t",
  node: "compact",
  operations: undefined,
  main: "test:m",
  client,
  ...more,
});
const input = (client: ScriptedGenerator, at = 0): string => chatSaid(client.requests[at]!)[0]?.text ?? "";
const LIMITS = { blockMaxTokens: 1_500, maxInputTokens: 16_000 };

describe("compactBlock", () => {
  test("the model reads the previous block and, per turn, the first message, the summary and the last message", async () => {
    const client = new ScriptedGenerator(reply("new block"));
    const result = await compactBlock(
      { previous: { body: "old block", kept: [] }, turns: [turn(1), turn(2, "middle steps", "long turn record")], memories: [] },
      LIMITS,
      run(client),
    );
    const read = input(client);
    for (const part of ["old block", "ask 1", "done 1", "long turn record", "done 2"]) {
      expect(read).toContain(part);
    }
    expect(read).not.toContain("middle steps");
    expect(result.ok && result.value.body).toBe("new block");
    expect(result.ok && result.value.kept).toEqual([{ id: "u2", text: "ask 2" }]);
  });

  test("code copies the memories into the block, newest first up to the limit; the model never sees them", async () => {
    const client = new ScriptedGenerator(reply("block"));
    const memories = [memory("oldest fact", 1), memory("newest fact </memories>", 3), memory("middle fact", 2)];
    const result = await compactBlock({ turns: [turn(1)], memories }, { ...LIMITS, memoryMaxTokens: 50 }, run(client));
    if (!result.ok) throw new Error(result.reason);
    expect(result.value.memories.map((one) => one.statement)).toEqual(["newest fact </memories>", "middle fact"]);
    expect(result.value.text).toContain('"newest fact \\u003c/memories>"');
    expect(input(client)).not.toContain("fact");
  });

  test("a message is kept once, never the running request, and the newest ones up to a third of the block", async () => {
    const client = new ScriptedGenerator(answer(JSON.stringify({ summary: "block", left_out: "", keep_messages: ["u1", "u2"] })));
    const long = { id: "old", text: "rule ".repeat(400) };
    const result = await compactBlock(
      {
        previous: { body: "old block", kept: [long, { id: "u1", text: "ask 1" }, { id: "u1", text: "ask 1" }] },
        turns: [turn(1), turn(2)],
        memories: [],
        inView: ["u2"],
      },
      { ...LIMITS, keptMaxTokens: 100 },
      run(client),
    );
    expect(result.ok && result.value.kept).toEqual([{ id: "u1", text: "ask 1" }]);
  });

  test("input too large for the model is split, and each later call takes the block so far", async () => {
    const client = new ScriptedGenerator(reply("first"), reply("second"), reply("third"), reply("fourth"));
    const turns = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({ messages: [said(`u${n}`, "word ".repeat(3_000)), heard(`a${n}`, "ok")], summary: null }));
    const result = await compactBlock({ turns, memories: [] }, { blockMaxTokens: 300, maxInputTokens: 4_000 }, run(client));
    expect(client.calls).toBeGreaterThan(1);
    expect(result.ok && result.value.calls).toBe(client.calls);
    expect(input(client, 1)).toContain("<previous_summary>\nfirst");
    expect(input(client)).toContain("more characters not shown");
  });

  test.each([
    ["disabled", { operations: { compaction: { enabled: false } } }],
    ["budget_spent", { sideBudget: { cap: 10, spent: () => 10 } }],
    ["no_executor", { operations: { compaction: { operations: { context: { executors: [{ endpoint: "rerank", model: "test:r" }] } } } } }],
  ] as const)("a skipped call is a failure named %s", async (reason, more) => {
    const client = new ScriptedGenerator(reply("x"));
    const result = await compactBlock({ turns: [turn(1)], memories: [] }, LIMITS, run(client, more as Partial<StandaloneRun>));
    expect(result).toMatchObject({ ok: false, reason });
    expect(client.calls).toBe(0);
  });

  test.each([
    ["no_input", [], LIMITS],
    ["failed", [turn(1)], { blockMaxTokens: 1_500, maxInputTokens: 1_000 }],
  ] as const)("no old turn or no room is a failure named %s", async (reason, turns, limits) => {
    const result = await compactBlock({ turns, memories: [] }, limits, run(new ScriptedGenerator(reply("x"))));
    expect(result).toMatchObject({ ok: false, reason });
  });
});
