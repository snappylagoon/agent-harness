import { describe, expect, test } from "bun:test";

import { AiMessageSchema, AiRole, aiMessageFromText } from "@agent-harness/core/Messages";
import type { AiMessage } from "@agent-harness/core/Messages";
import { summarizeTurn } from "@agent-harness/agent/operations/TurnSummaryCall";
import type { StandaloneRun } from "@agent-harness/agent/operations/Standalone";
import { ScriptedGenerator, answer, chatSaid, chatSystemText } from "./EngineSupport";

const MESSAGES: readonly AiMessage[] = [
  aiMessageFromText(AiRole.USER, "Deploy the service.", { id: "u1" }),
  aiMessageFromText(AiRole.ASSISTANT, "Deployed on Friday.", { id: "a1" }),
];
const MEMORY_ON = { memory: { operations: { extract: { enabled: true } } } };
const fact = (text: string, from = "u1") => ({ kind: "fact", text, from_messages: [from], tags: ["Deploy"] });
const reply = (body: unknown): ReturnType<typeof answer> => answer(JSON.stringify(body));

const run = (client: ScriptedGenerator, more: Partial<StandaloneRun> = {}): StandaloneRun => ({
  sessionId: "s",
  timelineId: "t",
  node: "compact",
  operations: undefined,
  main: "test:m",
  client,
  ...more,
});

const sent = (client: ScriptedGenerator): { system: string; user: string } => {
  const request = client.requests[0]!;
  return { system: chatSystemText(request), user: chatSaid(request)[0]?.text ?? "" };
};

describe("summarizeTurn", () => {
  test("with memory on, one call returns the summary and the memories by the rules of memory.extract", async () => {
    const client = new ScriptedGenerator(reply({ summary: "Deployed.", memories: [fact("Deploys happen on Friday."), fact("Ann uses bun.")] }));
    const result = await summarizeTurn({ messages: MESSAGES, known: ["Ann uses bun."] }, run(client, { operations: MEMORY_ON }));
    expect(client.calls).toBe(1);
    expect(result.ok && result.value.text).toBe("Deployed.");
    expect(result.ok && result.value.memories).toEqual([{ kind: "fact", text: "Deploys happen on Friday.", fromMessages: ["u1"], tags: ["deploy"] }]);
    expect(sent(client).system).toContain("list statements worth keeping");
    expect(sent(client).user).toContain("<known>");
  });

  test("a tool result is read past the standard cut when the model's window has room", async () => {
    const client = new ScriptedGenerator(reply({ summary: "Read it." }));
    const output = `${"filler ".repeat(600)}The code is AB-1234.`;
    const messages: readonly AiMessage[] = [
      MESSAGES[0]!,
      AiMessageSchema.parse({ id: "c1", role: "assistant", content: [{ kind: "tool_use", toolUseId: "t1", name: "read", input: {} }] }),
      AiMessageSchema.parse({ id: "r1", role: "tool", content: [{ kind: "tool_result", toolUseId: "t1", output }] }),
    ];
    await summarizeTurn({ messages }, run(client));
    expect(sent(client).user).toContain("AB-1234");
  });

  test.each([
    ["memory off", undefined, undefined],
    ["the after-turn job still runs", MEMORY_ON, false],
  ])("%s: the call asks for the summary only", async (_name, operations, extractMemories) => {
    const client = new ScriptedGenerator(reply({ summary: "Deployed." }));
    const result = await summarizeTurn({ messages: MESSAGES, extractMemories }, run(client, { operations }));
    expect(result.ok && result.value.memories).toBeUndefined();
    expect(sent(client).system).not.toContain("memories");
  });

  test("a running turn sends the stored summary and only the new steps", async () => {
    const client = new ScriptedGenerator(reply({ summary: "Whole turn." }));
    await summarizeTurn({ messages: MESSAGES.slice(1), previousSummary: "Asked to deploy." }, run(client));
    expect(sent(client).user).toStartWith("<previous_summary>\nAsked to deploy.");
    expect(sent(client).user).not.toContain("Deploy the service.");
    expect(sent(client).system).toContain("record of the earlier steps");
  });

  test("a memory from a message that is not in the input is refused once, then dropped and the summary kept", async () => {
    const client = new ScriptedGenerator(reply({ summary: "x", memories: [fact("A.", "zz")] }));
    const result = await summarizeTurn({ messages: MESSAGES }, run(client, { operations: MEMORY_ON }));
    expect(client.calls).toBe(2);
    expect(result).toMatchObject({ ok: true, value: { text: "x", memories: [] } });
  });

  test.each([
    ["disabled", { operations: { summaries: { operations: { turn: { enabled: false } } } } }],
    ["budget_spent", { sideBudget: { cap: 10, spent: () => 10 } }],
    ["no_executor", { operations: { summaries: { operations: { turn: { executors: [{ endpoint: "rerank", model: "test:r" }] } } } } }],
  ] as const)("a skipped call is a failure named %s", async (reason, more) => {
    const client = new ScriptedGenerator(reply({ summary: "x" }));
    const result = await summarizeTurn({ messages: MESSAGES }, run(client, more as Partial<StandaloneRun>));
    expect(result).toMatchObject({ ok: false, reason });
    expect(client.calls).toBe(0);
  });
});
