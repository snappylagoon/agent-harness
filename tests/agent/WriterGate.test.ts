import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiErrorCode } from "@agent-harness/core";
import { builtinTools } from "@agent-harness/agent/tools/Builtin";
import { AiToolInvocationSchema, aiToolListOf } from "@agent-harness/agent/tools/Contract";
import type { AiToolOutcome } from "@agent-harness/agent/tools/Contract";
import { bashWrites } from "@agent-harness/agent/tools/WriterGate";

// The one-writer gate: a session that is not the writer of its task folder cannot write there, and can still read.

const WRITER = "writer-session-1";
const base = mkdtempSync(join(tmpdir(), "ah-gate-"));
mkdirSync(base, { recursive: true });
writeFileSync(join(base, "a.txt"), "hello");
afterAll(() => rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

const ALL = ["bash", "file_read", "file_write", "move_file"] as const;
const busy = builtinTools(base, { tools: ALL, writeRefusal: () => WRITER });
const free = builtinTools(base, { tools: ALL, writeRefusal: () => null });

async function call(runtime: typeof busy, tool: string, input: Record<string, unknown>): Promise<AiToolOutcome> {
  return await runtime.invoke(AiToolInvocationSchema.parse({ callId: "c1", tool, input, enabled: aiToolListOf([tool]), conversationId: "s1" }));
}

const writes: [string, Record<string, unknown>][] = [
  ["file_write", { op: "write", path: "b.txt", content: "x" }],
  ["file_write", { op: "edit", path: "a.txt", old_text: "hello", new_text: "bye" }],
  ["move_file", { from: "a.txt", to: "c.txt" }],
  ["bash", { command: "touch x" }],
];
const reads: [string, Record<string, unknown>][] = [
  ["file_read", { op: "read", path: "a.txt" }],
  ["file_read", { op: "list" }],
  ["bash", { command: "ls" }],
];

describe("the writer gate", () => {
  test.each(writes)("refuses %s when another session is the writer", async (tool, input) => {
    const outcome = await call(busy, tool, input);
    expect(outcome.kind).toBe("failed");
    if (outcome.kind === "failed") {
      expect(outcome.error.code).toBe(AiErrorCode.TaskFolderWriterBusy);
      expect(outcome.error.message).toContain(WRITER);
    }
  });

  test.each(reads)("allows %s when another session is the writer", async (tool, input) => {
    expect((await call(busy, tool, input)).kind).toBe("completed");
  });

  test("lets a write through when this session may write", async () => {
    expect((await call(free, "file_write", { op: "write", path: "d.txt", content: "x" })).kind).toBe("completed");
  });

  test.each([["ls", false], ["touch x", true], ["rm -rf x", true]] as const)("bashWrites(%s) is %p", (command, expected) => {
    expect(bashWrites(command)).toBe(expected);
  });
});
