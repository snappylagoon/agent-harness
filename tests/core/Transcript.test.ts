import { describe, expect, test } from "bun:test";

import {
  aiConversationIssue,
  aiMessagesAnswering,
  aiMessagesCloseOpenToolCalls,
  aiMessagesOpenToolUseIds,
  aiMessagesSent,
  aiMessagesWithoutReasoning,
} from "@agent-harness/core/generation/Transcript";
import { AiMessageSchema, AiRole, aiMessageFromText } from "@agent-harness/core/Messages";
import type { AiMessage } from "@agent-harness/core/Messages";
import { AiToolSchema } from "@agent-harness/core/ToolDefinition";

const user = (id: string | null, text = "hi"): AiMessage => aiMessageFromText(AiRole.USER, text, { id });
const call = (id: string | null, ...toolUseIds: string[]): AiMessage =>
  AiMessageSchema.parse({
    id,
    role: AiRole.ASSISTANT,
    content: toolUseIds.map((toolUseId) => ({ kind: "tool_use", toolUseId, name: "x", input: {} })),
  });
const answer = (id: string | null, ...toolUseIds: string[]): AiMessage =>
  AiMessageSchema.parse({
    id,
    role: AiRole.TOOL,
    content: toolUseIds.map((toolUseId) => ({ kind: "tool_result", toolUseId, output: "ok" })),
  });
const tool = (name: string) => AiToolSchema.parse({ name, description: "d", inputSchema: { type: "object" } });

/** The first rule a conversation of these messages breaks (`extra` may add a system message or tools), or null. */
const issue = (messages: readonly AiMessage[], extra: { system?: AiMessage; tools?: ReturnType<typeof tool>[] } = {}): string | null =>
  aiConversationIssue({ system: extra.system ?? null, messages, ...(extra.tools === undefined ? {} : { tools: extra.tools }) });

describe("the rules of a conversation", () => {
  test("a user message alone is well formed", () => {
    expect(issue([user("u1")])).toBeNull();
  });

  const system = (id: string) => aiMessageFromText(AiRole.SYSTEM, "be brief", { id });
  const embedding = AiMessageSchema.parse({ id: "a1", role: AiRole.ASSISTANT, content: [{ kind: "embedding", vector: [1, 2] }] });
  test.each([
    ["a non-system message in `system`", () => issue([user("u1")], { system: user("s1") }), /system must be a system message/],
    ["a system message in `messages`", () => issue([system("s1"), user("u1")]), /belongs in `system`/],
    ["a first message that is not from the user", () => issue([aiMessageFromText(AiRole.ASSISTANT, "x")]), /first message must be from the user/],
    ["no messages", () => issue([]), /first message must be from the user/],
    ["duplicate tool names", () => issue([user("u1")], { tools: [tool("x"), tool("x")] }), /tool names must be unique/],
    ["two messages with the same id", () => issue([user("same"), aiMessageFromText(AiRole.ASSISTANT, "ok", { id: "same" })]), /message ids must be unique/],
    ["the system message sharing an id", () => issue([user("same")], { system: system("same") }), /message ids must be unique/],
    ["an embedding part anywhere", () => issue([user("u1"), embedding]), /embedding content is a response/],
    ["a call skipped before the next message", () => issue([user("u1"), call("a1", "t1"), user("u2")]), /unanswered before the next user message/],
    ["an answer to nothing", () => issue([user("u1"), answer("r1", "ghost")]), /answers no tool_use/],
    [
      "an answer to a call that is not directly before it",
      () => issue([user("u1"), call("a1", "t1"), answer("r1", "t1"), aiMessageFromText(AiRole.USER, "x"), answer("r2", "t1")]),
      /answers no tool_use/,
    ],
    ["a second answer", () => issue([user("u1"), call("a1", "t1"), answer("r1", "t1"), answer("r2", "t1")]), /answered more than once/],
  ] as const)("%s is refused", (_name, run, expected) => {
    expect(run()).toMatch(expected);
  });

  test.each([
    ["messages with no id never collide", [user(null), aiMessageFromText(AiRole.ASSISTANT, "ok"), user(null)]],
    ["a call answered once", [user("u1"), call("a1", "t1", "t2"), answer("r1", "t1", "t2")]],
    ["answers split across several tool messages", [user("u1"), call("a1", "t1", "t2"), answer("r1", "t1"), answer("r2", "t2")]],
    ["calls still open at the end", [user("u1"), call("a1", "t2", "t1"), answer("r1", "t1")]],
  ])("%s is well formed", (_name, messages) => {
    expect(issue(messages)).toBeNull();
  });

  test("answering is the caller of the latest user message", () => {
    const mine = AiMessageSchema.parse({ id: "u2", role: AiRole.USER, content: [{ kind: "text", text: "hi" }], caller: { id: "person" } });
    expect(aiMessagesAnswering([user("u1"), aiMessageFromText(AiRole.ASSISTANT, "x"), mine])?.id).toBe("person");
    expect(aiMessagesAnswering([user("u1")])).toBeNull();
  });
});

describe("open tool calls", () => {
  test("the calls open at the end are listed in call order", () => {
    expect(aiMessagesOpenToolUseIds([user("u1"), call("a1", "t2", "t1"), answer("r1", "t1")])).toEqual(["t2"]);
    expect(aiMessagesOpenToolUseIds([user("u1")])).toEqual([]);
  });

  test("closing open calls appends one error tool message, in call order, and keeps the rest", () => {
    const messages = [user("u1"), call("a1", "t1", "t2", "t3"), answer("r1", "t2")];
    const closed = aiMessagesCloseOpenToolCalls(messages, "timed out", { messageId: "r2" });
    expect(aiMessagesOpenToolUseIds(closed)).toEqual([]);
    const closing = closed[closed.length - 1]!;
    expect(closing.id).toBe("r2");
    expect(closing.role).toBe(AiRole.TOOL);
    expect(closing.content.map((part) => (part.kind === "tool_result" ? [part.toolUseId, part.isError] : null))).toEqual([
      ["t1", true],
      ["t3", true],
    ]);
    // the assistant message is never rebuilt: same content, same ids
    expect(closed[1]).toEqual(messages[1]!);
  });

  test("closing with nothing open changes nothing", () => {
    const messages = [user("u1"), call("a1", "t1"), answer("r1", "t1")];
    expect(aiMessagesCloseOpenToolCalls(messages, "x")).toBe(messages);
  });
});

describe("unsent roles", () => {
  const step = AiRole.register("step");
  const recorded = (id: string): AiMessage => aiMessageFromText(step, "note", { id });

  test("the rules hold over the sent messages only", () => {
    // an unsent message first, and between a call and its result, is fine
    const messages = [recorded("n0"), user("u1"), call("a1", "t1"), recorded("n1"), answer("r1", "t1")];
    expect(issue(messages)).toBeNull();
    expect(aiMessagesOpenToolUseIds(messages)).toEqual([]);
  });

  test("sent drops them and is the same value when there are none", () => {
    const plain = [user("u1")];
    expect(aiMessagesSent(plain)).toBe(plain);
    expect(aiMessagesSent([user("u1"), recorded("n1")])).toHaveLength(1);
  });

  test("an unsent role carries only text", () => {
    expect(() => AiMessageSchema.parse({ id: "n", role: step, content: [{ kind: "tool_use", toolUseId: "t", name: "x" }] })).toThrow();
  });
});

describe("without reasoning", () => {
  test("drops reasoning blocks and the message they leave empty", () => {
    const thinking = AiMessageSchema.parse({
      id: "a1",
      role: AiRole.ASSISTANT,
      content: [
        { kind: "reasoning", text: "hmm", signature: "sig" },
        { kind: "text", text: "answer" },
      ],
    });
    const onlyThinking = AiMessageSchema.parse({ id: "a2", role: AiRole.ASSISTANT, content: [{ kind: "reasoning", text: "hmm", signature: "sig" }] });
    const stripped = aiMessagesWithoutReasoning([user("u1"), thinking, user("u2"), onlyThinking]);
    expect(stripped.map((message) => message.id)).toEqual(["u1", "a1", "u2"]);
    expect(stripped[1]!.content.map((part) => part.kind)).toEqual(["text"]);
    const plain = [user("u1")];
    expect(aiMessagesWithoutReasoning(plain)).toBe(plain);
  });
});
