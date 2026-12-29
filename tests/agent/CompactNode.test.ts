import { describe, expect, test } from "bun:test";

import { AiErrorCode, aiMessageExtensions, isAiCallError } from "@agent-harness/core";
import { AiRole, aiMessageFromText, aiMessageText } from "@agent-harness/core/Messages";
import type { AiMessage } from "@agent-harness/core/Messages";
import { textInTextOut } from "@agent-harness/core/models/Capabilities";
import { countingIds } from "@agent-harness/core/Ids";
import { OPERATIONS } from "@agent-harness/core/operations/Names";
import { AiAgent } from "@agent-harness/agent/Agent";
import type { IAiCompactionHost, StoredTurnSummary, TurnSummaryToSave } from "@agent-harness/agent/default/compaction/Host";
import { keptSkillParts } from "@agent-harness/agent/default/compaction/Skills";
import { limitsOf } from "@agent-harness/agent/default/compaction/Pass";
import { Compact } from "@agent-harness/agent/default/nodes/Compact";
import { AiOutcome } from "@agent-harness/agent/engine/Node";
import { KEEP_CHARS, cutToolResults, dedupeSkillParts } from "@agent-harness/agent/engine/Shrink";
import { HookDispatcher, HookEvent } from "@agent-harness/agent/hooks/index";
import type { HookPayload } from "@agent-harness/agent/hooks/index";
import { TurnHooks } from "@agent-harness/agent/hooks/TurnHooks";
import {
  AiAgentContextSchema,
  aiAgentContextAppended,
  aiAgentContextEstimatedTokens,
  aiAgentContextSentMessages,
  aiAgentContextToContext,
} from "@agent-harness/agent/records/Context";
import type { AiAgentContext } from "@agent-harness/agent/records/Context";
import { AiContextCompactedExtension, AiGeneratedSchema, AiSummarizedExtension, stepMessage } from "@agent-harness/agent/records/Messages";
import { OperationsSettingsSchema } from "@agent-harness/agent/records/Settings";
import { ScriptedGenerator, agentContext, answer, chatSaid, recordingStep, user } from "./EngineSupport";

const long = "word ".repeat(400);
const assistant = (id: string, text: string): AiMessage => aiMessageFromText(AiRole.ASSISTANT, text, { id });
const toolUse = (id: string): AiMessage =>
  ({ id: `a-${id}`, role: AiRole.ASSISTANT, content: [{ kind: "tool_use", toolUseId: id, name: "read", input: {} }], caller: null }) as AiMessage;
const toolResult = (id: string, output: string): AiMessage =>
  ({ id: `r-${id}`, role: AiRole.TOOL, content: [{ kind: "tool_result", toolUseId: id, output, isError: false }], caller: null }) as AiMessage;
const conversation = (): AiMessage[] => [user("u1", long), assistant("a1", long), user("u2", long), assistant("a2", long), user("u3", "Go on.")];

const block = (summary: string) => answer(JSON.stringify({ summary, left_out: "", keep_messages: [] }));
const turnSummary = (summary: string) => answer(JSON.stringify({ summary }));

function operations(options: object = {}, enabled = true) {
  return OperationsSettingsSchema.parse({
    compaction: {
      enabled,
      operations: { context: { options: { trigger_mode: "every_tokens", trigger_tokens: 1_200, recent_tokens: 100, block_max_tokens: 400, ...options } } },
    },
  });
}

const context = (messages = conversation(), options: object = {}, enabled = true): AiAgentContext => {
  const base = agentContext(messages, { turnLength: 1 });
  const settings = { ...base.settings, operations: operations(options, enabled) };
  return AiAgentContextSchema.parse({ ...base, settings, turn: { ...base.turn, settings } });
};

const appendedTo = (start: AiAgentContext, messages: readonly AiMessage[]): AiAgentContext => messages.reduce(aiAgentContextAppended, start);
const recordsOf = (messages: readonly AiMessage[]) => messages.flatMap((message) => aiMessageExtensions(message, AiContextCompactedExtension));
const said = (generator: ScriptedGenerator, at: number): string => chatSaid(generator.requests[at]!).map((one) => one.text).join("\n");
const ids = countingIds("made");
const run = (generator: ScriptedGenerator, start: AiAgentContext, host: IAiCompactionHost | null = null) =>
  new Compact().run({ context: start }, recordingStep(generator, { extra: { compaction: host, ids } }).step);

function memoryHost(turns: Record<string, string>) {
  const rows = new Map<string, StoredTurnSummary>();
  const saved: TurnSummaryToSave[] = [];
  const host: IAiCompactionHost = {
    turns: new Map(Object.entries(turns)),
    turnSummaries: async (ids) => new Map(ids.flatMap((id) => (rows.has(id) ? [[id, rows.get(id)!] as const] : []))),
    memoriesOf: async () => [],
    extractsMemories: async () => false,
    saveTurnSummary: async (summary) => {
      saved.push(summary);
      rows.set(summary.turnId, { content: summary.content, throughMessageId: summary.throughMessageId });
    },
    saveBlock: async () => "sum-1",
  };
  return { host, saved };
}
const TURNS = { u1: "t-1", a1: "t-1", u2: "t-2", a2: "t-2" };

describe("the size check before a model call", () => {
  test("system instructions and declared tools count", () => {
    const sized = {
      ...agentContext([user("u", " a".repeat(100))]),
      system: aiMessageFromText(AiRole.SYSTEM, " b".repeat(100)),
      tools: [{ name: "read", description: "Read a file", inputSchema: { type: "object" } }],
    };
    const request = aiAgentContextToContext(sized);
    if (isAiCallError(request)) throw new Error(request.message);
    expect(aiAgentContextEstimatedTokens(sized)).toBeGreaterThan(208);
  });

  test.each([
    ["under the trigger", { trigger_tokens: 100_000 }, true],
    ["compaction switched off", {}, false],
  ])("%s: no call, nothing appended", async (_name, options, enabled) => {
    const generator = new ScriptedGenerator(block("x"));
    const out = await run(generator, context(conversation(), options, enabled));
    expect([out.outcome, out.messages.length, generator.calls]).toEqual([AiOutcome.Success, 0, 0]);
  });
});

describe("the window of the model", () => {
  test.each([
    ["the input limit is smaller", 100_000, 120_000, 100_000],
    ["the prompt limit is smaller", 120_000, 100_000, 100_000],
    ["no prompt limit", 100_000, undefined, 100_000],
  ])("%s", async (_name, maxTokens, maxPromptTokens, window) => {
    class Limited extends ScriptedGenerator {
      override async capabilities() {
        const all = textInTextOut({ contextTokens: maxTokens, outputTokens: 100 });
        return { ...all, input: { ...all.input, maxTokens, maxPromptTokens } };
      }
    }
    expect((await limitsOf(context(), new Limited())).window).toBe(window);
  });
});

describe("over the trigger", () => {
  test("one call: the block takes the place of the old turns, and the record says what happened", async () => {
    const generator = new ScriptedGenerator(block("the earlier talk"));
    const start = context();
    const out = await run(generator, start);
    expect(generator.calls).toBe(1);
    const [record] = recordsOf(out.messages);
    expect(record).toMatchObject({ outcome: "compacted", failureReason: null });
    expect(record!.tokensAfter).toBeLessThan(record!.tokensBefore);
    const sent = aiAgentContextSentMessages(appendedTo(start, out.messages));
    // The newest item is over recent_tokens by itself, and stays.
    expect(sent.map((message) => message.id)).toEqual([record!.summaryMessageId!, "a2", "u3"]);
    expect(aiMessageText(sent[0]!)).toContain("the earlier talk");
  });

  test("pre_compact fires once before the call, post_compact after it", async () => {
    const generator = new ScriptedGenerator(block("x"));
    const seen: [string, number][] = [];
    const dispatcher = new HookDispatcher();
    class Spy extends TurnHooks {
      override emit(...args: Parameters<TurnHooks["emit"]>): void {
        seen.push([args[0], generator.calls]);
        super.emit(...args);
      }
    }
    dispatcher.register({ id: "see", event: HookEvent.PreCompact, handler: (_payload: HookPayload) => undefined });
    const hooks = new Spy({ dispatcher, context: { sessionId: "s1", tenant: "acme", turnId: "t1" }, now: () => new Date(0) });
    await new Compact().run({ context: context() }, recordingStep(generator, { extra: { hooks } }).step);
    expect(seen).toEqual([
      [HookEvent.PreCompact, 0],
      [HookEvent.PostCompact, 1],
    ]);
  });

  test("a stored block of the session is used again with no call", async () => {
    const checkpoint = { id: "cp1", content: "stored block", throughTurnId: "t-2", coveredTurnIds: ["t-1", "t-2"], coveredMessageIds: ["u1", "a1", "u2", "a2"] };
    const start = AiAgentContextSchema.parse({ ...context(), availableSummaries: [checkpoint] });
    const generator = new ScriptedGenerator(block("x"));
    const out = await run(generator, start);
    expect(generator.calls).toBe(0);
    expect(recordsOf(out.messages)[0]).toMatchObject({ activeSummaryId: "cp1" });
    expect(aiAgentContextSentMessages(appendedTo(start, out.messages)).map(aiMessageText).join()).toContain("stored block");
  });
});

describe("turn summaries are made once", () => {
  const options = { long_turn_tokens: 100 };

  test("each long turn gets one, saved before the block; another branch with the same turns asks only for the block", async () => {
    const { host, saved } = memoryHost(TURNS);
    const first = new ScriptedGenerator(turnSummary("one"), turnSummary("two"), block("made"));
    await run(first, context(conversation(), options), host);
    expect(first.calls).toBe(3);
    expect(saved.map((one) => one.turnId).sort()).toEqual(["t-1", "t-2"]);

    const fork = new ScriptedGenerator(block("made again"));
    await run(fork, context(conversation(), options), host);
    expect(fork.calls).toBe(1);
    expect(saved).toHaveLength(2);
  });

  test("a running turn that is compacted again reads the block and the new steps, not the old ones", async () => {
    const steps = (from: number, to: number) =>
      Array.from({ length: to - from }, (_, at) => [toolUse(`tu-${from + at}`), toolResult(`tu-${from + at}`, `result${from + at} ${"word ".repeat(200)}`)]).flat();
    const start = appendedTo(context([user("u1", "Read the files.")]), steps(0, 8));
    const generator = new ScriptedGenerator(block("first block"), block("second block"));
    const one = await run(generator, start);
    expect(recordsOf(one.messages)[0]?.outcome).toBe("compacted");
    const two = await run(generator, appendedTo(appendedTo(start, one.messages), steps(8, 16)));
    expect(recordsOf(two.messages)[0]?.outcome).toBe("compacted");
    expect(generator.calls).toBe(2);
    expect(said(generator, 1)).toContain("first block");
    expect(said(generator, 1)).not.toContain("result0 ");
  });
});

describe("a single newest tool result that is too large", () => {
  test("is cut, and stays with its call", async () => {
    const start = appendedTo(context([user("u1", "Read it.")]), [toolUse("tu-1"), toolResult("tu-1", "word ".repeat(20_000))]);
    const generator = new ScriptedGenerator(block("x"));
    const out = await run(generator, start);
    const sent = aiAgentContextSentMessages(appendedTo(start, out.messages));
    const parts = sent.flatMap((message) => message.content);
    expect(parts.filter((part) => part.kind === "tool_use")).toHaveLength(1);
    const [result] = parts.flatMap((part) => (part.kind === "tool_result" ? [part] : []));
    expect(result!.output.length).toBeLessThan(10_000);
    expect(aiAgentContextEstimatedTokens(appendedTo(start, out.messages))).toBeLessThanOrEqual(1_200);
  });
});

describe("a pass that cannot get under the trigger", () => {
  test("goes on, and is not tried again before the input has grown", async () => {
    const generator = new ScriptedGenerator(block("x"));
    const start = context([user("u1", long), assistant("a1", "ok"), user("u2", "word ".repeat(1_200))]);
    const one = await run(generator, start);
    expect(recordsOf(one.messages)[0]?.outcome).toBe("short");
    const two = await run(generator, appendedTo(appendedTo(start, one.messages), [toolUse("tu-1"), toolResult("tu-1", "found")]));
    expect([two.outcome, two.messages.length, generator.calls]).toEqual([AiOutcome.Success, 0, 1]);
  });
});

describe("a failed compaction", () => {
  class SmallWindow extends ScriptedGenerator {
    override async capabilities() {
      return textInTextOut({ contextTokens: 1_500, outputTokens: 100 });
    }
  }

  test("over the hard limit: the node fails with a context overflow", async () => {
    const out = await run(new SmallWindow(answer("not json")), context());
    expect(out.outcome).toBe(AiOutcome.Failed);
    expect(out.error?.code).toBe(AiErrorCode.ContextOverflow);
    expect(recordsOf(out.messages)[0]).toMatchObject({ outcome: "failed", failureReason: expect.any(String) });
  });

  test("under the hard limit the turn goes on", async () => {
    const out = await run(new ScriptedGenerator(answer("not json")), context());
    expect(out.outcome).toBe(AiOutcome.Success);
    expect(recordsOf(out.messages)[0]?.outcome).not.toBe("compacted");
  });

  test("a failed block does not count as compacted when the provider counted the input", async () => {
    const counted = appendedTo(context([user("u1", "a"), assistant("a1", "b"), user("u2", "c")]), [
      stepMessage([AiGeneratedSchema.parse({ node: "generate", model: "test:m", usage: { inputTokens: 3_000, outputTokens: 5 }, stopReason: "end_turn" })], { id: "g1" }),
    ]);
    const out = await run(new ScriptedGenerator(answer("not json")), counted);
    expect(recordsOf(out.messages)[0]?.outcome).toBe("short");
  });

  test("an agent's turn sends nothing when the input cannot fit", async () => {
    const generator = new SmallWindow(answer("not json"));
    const agent = new AiAgent("a", { model: "test:m", client: generator, settings: { maxOutputTokens: 100, operations: operations() } });
    const response = await agent.request("word ".repeat(3_000));
    expect(response.status).toBe("failed");
    expect(generator.requests.filter((request) => chatSaid(request).some((one) => one.text.startsWith("word word")))).toHaveLength(0);
  });
});

describe("the deterministic shrink", () => {
  test("a stored id keeps the start of its result and says what it cut", () => {
    const message = toolResult("tu-1", "x".repeat(KEEP_CHARS * 3));
    const [part] = cutToolResults(message, new Map([["tu-1", KEEP_CHARS]])).content;
    expect(part?.kind === "tool_result" && part.output.length).toBeLessThan(KEEP_CHARS * 2);
  });

  test("a repeated skill payload keeps only the newest", () => {
    const skill = (id: string, text: string): AiMessage => ({
      id,
      role: AiRole.USER,
      content: [{ kind: "text", text: "ask" }, { kind: "text", text, source: { kind: "skill", name: "lint" } }],
      caller: null,
    });
    const out = dedupeSkillParts([skill("m1", "old"), user("m2"), skill("m3", "new")]);
    expect(out.map((message) => message.content.length)).toEqual([1, 1, 2]);
    expect(out[0]?.id).toBe("m1");
  });
});

describe("a block keeps the newest skill bodies of what it covers, within the budget", () => {
  const withSkill = (id: string, name: string, size: number): AiMessage => ({
    ...user(id),
    content: [{ kind: "text", text: "x".repeat(size), source: { kind: "skill", name } }],
  });

  test.each([
    ["both fit", 50, 50, ["a", "b"]],
    ["a body over the per-skill cap is skipped", 50, 25_000, ["a"]],
  ] as const)("%s", (_name, first, second, kept) => {
    const parts = keptSkillParts([withSkill("u1", "a", first), withSkill("u2", "b", second)]);
    expect(parts.map((part) => part.source?.name)).toEqual([...kept]);
  });
});

test("a summary record written before kept messages were stored reads with none", () => {
  const record = AiSummarizedExtension.schema.parse({
    node: OPERATIONS["summaries.session"].id,
    summaryMessageId: "s1",
    covers: ["m1"],
    keptMessages: ["m1"],
    address: "test:m",
    usage: { inputTokens: 1, outputTokens: 1 },
  });
  expect(record.kept).toEqual([]);
});
