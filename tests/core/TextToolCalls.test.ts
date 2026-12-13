import { describe, expect, test } from "bun:test";

import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { AiTurnSchema, AiStopReason, isAiCallError } from "@agent-harness/core/generation/Result";
import { repairTextToolCalls } from "@agent-harness/core/generation/TextToolCalls";
import { aiMessageToolUses } from "@agent-harness/core/Messages";
import { chatRequestOf, textContext } from "./BindingsSupport";

const B = "｜";
const tag = (name: string, attrs = "") => `<${B}DSML${B}${name}${attrs}>`;
const close = (name: string) => `</${B}DSML${B}${name}>`;
const param = (name: string, value: string, isString = true) =>
  `${tag("parameter", ` name="${name}" string="${isString}"`)}${value}${close("parameter")}`;
const invoke = (name: string, ...params: string[]) => `${tag("invoke", ` name="${name}"`)}\n${params.join("\n")}\n${close("invoke")}`;
const block = (...invokes: string[]) => `${tag("function_calls")}\n${invokes.join("\n")}\n${close("function_calls")}`;

const WRITE = {
  name: "write_file",
  description: "write",
  inputSchema: { type: "object", properties: { path: { type: "string" }, content: { type: "string" }, line: { type: "integer" } }, required: ["path", "content"] },
};
const context = (modelId = "deepseek.v3.2") => chatRequestOf(textContext({ modelId, tools: [WRITE] }));

function generation(content: unknown[], stopReason: AiStopReason = AiStopReason.EndTurn) {
  return AiTurnSchema.parse({
    message: { role: "assistant", content },
    stopReason,
    usage: { inputTokens: 1, outputTokens: 1 },
  });
}
const text = (value: string) => ({ kind: "text", text: value });
const use = (id: string, path: string) => ({ kind: "tool_use", toolUseId: id, name: "write_file", input: { path, content: "x" } });

describe("DSML written as text by DeepSeek", () => {
  test("text with no markup, and a model with no parser, come back untouched", () => {
    const plain = generation([text("hello <b>there</b>")]);
    expect(repairTextToolCalls(plain, context())).toBe(plain);
    const dsml = generation([text(block(invoke("write_file", param("path", "a"), param("content", "b"))))]);
    expect(repairTextToolCalls(dsml, context("anthropic.claude-haiku"))).toBe(dsml);
  });

  test("the marker Bedrock leaves beside real tool calls is cut, and the calls stand", () => {
    const real = generation([text(`Let me write it.\n\n${tag("function_calls").slice(0, -1)}`), use("t1", "a.md"), use("t2", "b.md")], AiStopReason.ToolUse);
    const out = repairTextToolCalls(real, context());
    if (isAiCallError(out)) {
      throw new Error("unexpected error");
    }
    expect(out.message.content.map((part) => (part.kind === "text" ? part.text : part.kind))).toEqual(["Let me write it.", "tool_use", "tool_use"]);
    expect(aiMessageToolUses(out.message).map((call) => call.toolUseId)).toEqual(["t1", "t2"]);
  });

  // [name, calls written in the text, tool inputs expected]
  const wellFormed: [string, string[], Record<string, unknown>[]][] = [
    ["one call", [invoke("write_file", param("path", "a.md"), param("content", "hello"))], [{ path: "a.md", content: "hello" }]],
    [
      "two calls, a number given as JSON",
      [invoke("write_file", param("path", "a"), param("content", "1")), invoke("write_file", param("path", "b"), param("content", "2"), param("line", "7", false))],
      [{ path: "a", content: "1" }, { path: "b", content: "2", line: 7 }],
    ],
  ];
  test.each(wellFormed)("a whole block with %s becomes tool_use parts, the text kept", (_name, invokes, inputs) => {
    const out = repairTextToolCalls(generation([text(`Now:\n${block(...invokes)}`)]), context());
    if (isAiCallError(out)) {
      throw new Error(out.message);
    }
    expect(out.stopReason).toBe(AiStopReason.ToolUse);
    expect(aiMessageToolUses(out.message).map((call) => call.input)).toEqual(inputs);
    expect(out.message.content[0]).toMatchObject({ kind: "text", text: "Now:" });
  });

  // [name, text, why it fails]
  const refused: [string, string, string][] = [
    ["a marker with no call", `Let me create it:\n${tag("function_calls").slice(0, -1)}`, "no call"],
    ["a block cut off before its end", `${tag("function_calls")}\n${tag("invoke", ' name="write_file"')}${param("path", "a")}`, "no call"],
    ["a tool that is not declared", block(invoke("rm_rf", param("path", "/"))), "not a declared tool"],
    ["a missing required argument", block(invoke("write_file", param("path", "a"))), "missing content"],
    ["an argument the tool does not take", block(invoke("write_file", param("path", "a"), param("content", "b"), param("force", "true", false))), "no argument force"],
    ["a wrong type", block(invoke("write_file", param("path", "a"), param("content", "b"), param("line", "seven", false))), "line"],
    ["stray text inside the block", `${tag("function_calls")}oops${invoke("write_file", param("path", "a"), param("content", "b"))}${close("function_calls")}`, "something other"],
  ];
  test.each(refused)("%s is a visible failure and nothing is made a call", (_name, written, why) => {
    const out = repairTextToolCalls(generation([text(written)]), context());
    expect(isAiCallError(out)).toBe(true);
    expect(out).toMatchObject({ code: AiErrorCode.ToolCallAsText, retryable: false });
    expect((out as { message: string }).message).toContain("could not be parsed");
    expect((out as { message: string }).message).toContain(why);
  });
});
