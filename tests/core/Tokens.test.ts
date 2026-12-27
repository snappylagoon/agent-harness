import { describe, expect, test } from "bun:test";

import { AiRole, AiMessageSchema, aiMessageFromText, aiFileFromDataUri } from "@agent-harness/core/Messages";
import { FILE_TOKENS, MESSAGE_OVERHEAD, roughContextShares, roughMessageTokens, roughTextTokens, roughTokenCounter } from "@agent-harness/core/Tokens";

describe("local o200k text counts", () => {
  test.each([
    ["", 0],
    ["hello world", 2],
    [" a".repeat(100), 100],
    ["a".repeat(200), 25],
    ["\u{1F600}".repeat(4), 4],
    ["\u4f60\u597d\u4e16\u754c", 2],
    ["<|endoftext|>", 7],
  ] as const)("counts %s as literal input", (text, tokens) => {
    expect(roughTextTokens(text)).toBe(tokens);
  });
});

describe("the rough count of messages", () => {
  test("an image costs a flat price, whatever its bytes are, never the size of its encoding", () => {
    const png = `data:image/png;base64,${Buffer.from(new Uint8Array(300_000).fill(7)).toString("base64")}`;
    const message = AiMessageSchema.parse({
      role: AiRole.USER,
      content: [{ kind: "text", text: "look" }, aiFileFromDataUri(png)],
    });
    expect(roughMessageTokens(message)).toBe(MESSAGE_OVERHEAD + 1 + FILE_TOKENS);
  });

  test("a message that is not sent costs nothing, and the counter adds the rest", () => {
    const one = aiMessageFromText(AiRole.USER, "hello there");
    expect(roughTokenCounter([one, one])).toBe(2 * roughMessageTokens(one));
  });

  test("a tool call and its result are counted, and so is the model's reasoning", () => {
    const message = AiMessageSchema.parse({
      role: AiRole.ASSISTANT,
      content: [
        { kind: "reasoning", text: "thinking about it for a while ".repeat(40) },
        { kind: "tool_use", toolUseId: "t1", name: "file_read", input: { op: "read", path: "a/b/c.txt" } },
      ],
    });
    expect(roughMessageTokens(message)).toBeGreaterThan(200);
  });
});

describe("the shares of a context", () => {
  const message = (role: string, content: unknown[]) => AiMessageSchema.parse({ role, content });
  const shares = roughContextShares(
    message("system", [{ kind: "text", text: "Be brief." }]),
    [
      message("user", [{ kind: "text", text: "What time is it?" }]),
      message("assistant", [{ kind: "text", text: "Let me look." }, { kind: "tool_use", toolUseId: "t1", name: "current_time", input: {} }]),
      message("tool", [{ kind: "tool_result", toolUseId: "t1", output: "12:00" }]),
    ],
    [{ name: "current_time" }],
  );

  test("a tool call and a tool result are their own kinds, not the text of the role that carries them", () => {
    expect(shares.toolCall).toBe(roughTextTokens("current_time") + roughTextTokens("{}"));
    expect(shares.toolResult).toBe(roughTextTokens("12:00") + MESSAGE_OVERHEAD);
    expect(shares.assistant).toBe(MESSAGE_OVERHEAD + roughTextTokens("Let me look."));
  });

  test("without tool definitions the total is the rough count of the messages", () => {
    const system = message("system", [{ kind: "text", text: "Be brief." }]);
    const user = message("user", [{ kind: "text", text: "Hello there" }]);
    const own = roughContextShares(system, [user]);
    expect(own.system + own.user + own.toolDefinitions).toBe(roughTokenCounter([system, user]));
  });
});
