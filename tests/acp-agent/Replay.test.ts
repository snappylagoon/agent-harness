import { describe, expect, it } from "bun:test";
import { AcpSessionUpdateKind, AcpToolCallStatus } from "../../packages/acp/src";
import { type AcpModeId, acpModeState, commandsToAvailable, modeOfSettings, transcriptToUpdates } from "../../packages/acp-agent/src";

const msg = (sequence: number, role: string, content: unknown[]) => ({ sequence, message: { role, content } });
const turn = (messages: unknown[], toolCalls: unknown[] = []) => ({ turn: { id: "t" }, messages, toolCalls });
const text = (value: string, source?: string) => ({ kind: "text", text: value, ...(source === undefined ? {} : { source: { kind: source, name: "x" } }) });
const use = { kind: "tool_use", toolUseId: "tu1", name: "bash", input: { command: "ls" } };
const kinds = (turns: unknown[]) => transcriptToUpdates(turns).map((u) => u.sessionUpdate);

describe("transcriptToUpdates", () => {
  it.each([
    ["user text", [turn([msg(1, "user", [text("hi")])])], [AcpSessionUpdateKind.UserMessageChunk]],
    ["assistant text and reasoning", [turn([msg(1, "assistant", [{ kind: "reasoning", text: "hmm" }, text("ok")])])], [AcpSessionUpdateKind.AgentThoughtChunk, AcpSessionUpdateKind.AgentMessageChunk]],
    ["a skill body and a command expansion are hidden", [turn([msg(1, "user", [text("body", "skill"), text("exp", "command"), text("/cmd:x", "command_line")])])], [AcpSessionUpdateKind.UserMessageChunk]],
    ["a system message", [turn([msg(1, "system", [text("rules")])])], []],
    ["a tool call with its result", [turn([msg(1, "assistant", [use]), msg(2, "tool", [{ kind: "tool_result", toolUseId: "tu1", output: "a", isError: false }])], [{ toolUseId: "tu1", state: "succeeded" }])], [AcpSessionUpdateKind.ToolCall, AcpSessionUpdateKind.ToolCallUpdate]],
    ["messages out of order", [turn([msg(2, "assistant", [text("b")]), msg(1, "user", [text("a")])])], [AcpSessionUpdateKind.UserMessageChunk, AcpSessionUpdateKind.AgentMessageChunk]],
    ["two turns", [turn([msg(1, "user", [text("a")])]), turn([msg(1, "user", [text("b")])])], [AcpSessionUpdateKind.UserMessageChunk, AcpSessionUpdateKind.UserMessageChunk]],
  ])("%s", (_label, turns, expected) => {
    expect(kinds(turns)).toEqual(expected);
  });

  it("a text replay equals the stored text, in order", () => {
    const updates = transcriptToUpdates([turn([msg(1, "user", [text("q")]), msg(2, "assistant", [text("a")])]), turn([msg(1, "user", [text("q2")])])]);
    expect(updates.map((u) => (u as { content: { text: string } }).content.text)).toEqual(["q", "a", "q2"]);
  });

  it.each([
    ["an error result", [msg(2, "tool", [{ kind: "tool_result", toolUseId: "tu1", output: "boom", isError: true }])], "failed", AcpToolCallStatus.Failed],
    ["a denied call with no result", [], "denied", AcpToolCallStatus.Failed],
    ["a result of a call that failed", [msg(2, "tool", [{ kind: "tool_result", toolUseId: "tu1", output: "x", isError: false }])], "failed", AcpToolCallStatus.Failed],
  ])("a failed tool: %s", (_label, results, state, status) => {
    const updates = transcriptToUpdates([turn([msg(1, "assistant", [use]), ...results], [{ toolUseId: "tu1", state }])]);
    expect(updates.at(-1)).toMatchObject({ sessionUpdate: AcpSessionUpdateKind.ToolCallUpdate, toolCallId: "tu1", status });
  });
});

describe("commandsToAvailable", () => {
  it("lists enabled commands and skills with their hints and skips the others", () => {
    const commands = [
      { name: "a", description: "A", enabled: true, allowed: true, arguments: [{ name: "x" }, { name: "y" }], argumentHint: "" },
      { name: "off", description: "", enabled: false, allowed: true, arguments: [] },
      { name: "no", description: "", enabled: true, allowed: false, arguments: [] },
    ];
    const skills = [{ name: "s", description: "S", inputs: [{ name: "q" }] }, { name: "t", description: "T", inputs: [] }];
    expect(commandsToAvailable(commands, skills)).toEqual([
      { name: "cmd:a", description: "A", input: { hint: "<x> <y>" } },
      { name: "skill:s", description: "S", input: { hint: "<q>" } },
      { name: "skill:t", description: "T" },
    ]);
  });
});

describe("modes", () => {
  it.each<[string, Parameters<typeof modeOfSettings>[0] | null, AcpModeId]>([
    ["nothing", null, "manual"],
    ["a mode", { settings: { effective: { agent: { permissions: { mode: "auto" } } } } }, "auto"],
    ["an unknown mode", { settings: { effective: { agent: { permissions: { mode: "x" } } } } }, "manual"],
    ["autonomous flag", { settings: { effective: { agent: { permissions: { autonomous: true } } } } }, "autonomous"],
  ])("modeOfSettings: %s", (_label, view, expected) => {
    expect(modeOfSettings(view)).toBe(expected);
  });

  it("acpModeState lists the four modes with a name each", () => {
    const state = acpModeState("auto");
    expect(state.currentModeId).toBe("auto");
    expect(state.availableModes.map((m) => m.id)).toEqual(["manual", "auto", "bypass_permissions", "autonomous"]);
    expect(state.availableModes.every((m) => m.name !== "")).toBe(true);
  });
});
