import { describe, expect, test } from "bun:test";

import { resultText } from "@agent-harness/agent/tools/Content";
import { jobTextCapped } from "@agent-harness/agent/tools/JobsMemory";
import { redact } from "@agent-harness/agent/tools/Overrides";

const withEmojiAtCut = `${"x".repeat(9)}😀tail`;

describe("a tool output cut at a limit is well formed and marked the way the summaries read", () => {
  test.each([
    ["an MCP result", (): string => resultText({ content: [{ type: "text", text: withEmojiAtCut }] }, 10)],
    ["a job's output", (): string => jobTextCapped(withEmojiAtCut, 10)],
  ])("%s", (_name, cut) => {
    expect(cut()).toBe(`${"x".repeat(9)}…[6 more characters not shown]`);
  });

  test("the redaction keeps the marker after the text it blanks", () => {
    const text = `${'{"secret": "abc"} and more '.repeat(2)}…[40 more characters not shown]`;
    expect(redact(text, new Set(["secret"]), new Map())?.endsWith("…[40 more characters not shown]")).toBe(true);
  });
});
