import { describe, expect, test } from "bun:test";

import { AiAgentEventKind } from "@agent-harness/agent/events/Kinds";

import type { JournalLine } from "../support/JournalVerifier";
import { toolCallsOf } from "./Live";

const K = AiAgentEventKind;
const line = (kind: string, call: Record<string, unknown>): JournalLine => ({ c: "commit", e: { kind, call } });

describe("toolCallsOf", () => {
  test("a started and a result line of one call become one call, with the last state", () => {
    const calls = toolCallsOf([
      line(K.ToolStarted, { toolUseId: "t1", name: "file_write", input: { op: "write", path: "a.txt" }, state: "running" }),
      line(K.ToolResult, { toolUseId: "t1", name: "file_write", state: "succeeded", result: { ok: true } }),
    ]);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ id: "t1", name: "file_write", args: { path: "a.txt" }, state: "succeeded", started: true, resulted: true, errorCode: null });
  });

  test("a refused call keeps its error code, and other kinds are ignored", () => {
    const calls = toolCallsOf([
      { c: "commit", e: { kind: K.TurnStarted } },
      line(K.ToolResult, { toolUseId: "t2", name: "file_read", state: "failed", error: { code: "outside_root" } }),
    ]);
    expect(calls).toEqual([expect.objectContaining({ id: "t2", started: false, resulted: true, state: "failed", errorCode: "outside_root" })]);
  });
});
