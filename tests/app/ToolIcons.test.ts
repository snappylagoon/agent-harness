import { expect, test } from "bun:test";
import { BuiltinTool } from "../../packages/agent/src/tools/BuiltinNames";
import { AGENT_SESSION, ASK_PARENT, SEND_MESSAGE } from "../../packages/core/src/DelegateTalk";
import { mcpToolName } from "../../packages/core/src/McpNames";
import { SCRIPT_TOOL_NAMES } from "../../packages/core/src/ToolGroups";
import { ToolIconKind, toolGroupIconKind, toolIconKindOf, toolKindOf } from "@agent-harness/app/features/chat/ToolIcons";
import { CANCELLED_DETAIL } from "@agent-harness/app/features/chat/Adapter";
import { TOOL_ICONS } from "@agent-harness/app/features/kinds/KindIcons";
import type { ToolPresentationOutcome } from "@agent-harness/app/features/chat/Adapter";

const ok: ToolPresentationOutcome = { status: "succeeded" };

test.each<[string, string, ToolIconKind]>([
  ["bash", BuiltinTool.Bash, ToolIconKind.Shell],
  ["terminal run", BuiltinTool.TerminalRun, ToolIconKind.Shell],
  ["process start", BuiltinTool.ProcessStart, ToolIconKind.Shell],
  ["file read", BuiltinTool.FileRead, ToolIconKind.Read],
  ["log read", BuiltinTool.LogRead, ToolIconKind.Read],
  ["file write", BuiltinTool.FileWrite, ToolIconKind.Edit],
  ["move file", BuiltinTool.MoveFile, ToolIconKind.Edit],
  ["grep", BuiltinTool.Grep, ToolIconKind.Search],
  ["glob", BuiltinTool.Glob, ToolIconKind.Search],
  ["http get", BuiltinTool.HttpGet, ToolIconKind.Web],
  ["browser tool", "browser_open", ToolIconKind.Web],
  ["agent message", SEND_MESSAGE, ToolIconKind.Agent],
  ["agent session", AGENT_SESSION, ToolIconKind.Agent],
  ["agent ask parent", ASK_PARENT, ToolIconKind.Agent],
  ["question", "ask_user_question", ToolIconKind.Ask],
  ["issue", "issue_create", ToolIconKind.Todo],
  ["memory", "memory", ToolIconKind.Search],
  ["session", "session", ToolIconKind.Search],
  ["skills", "skills", ToolIconKind.Read],
  ["current time", BuiltinTool.CurrentTime, ToolIconKind.Other],
  ["candidate", BuiltinTool.CandidateStart, ToolIconKind.Other],
  ["script tool", SCRIPT_TOOL_NAMES.run, ToolIconKind.Other],
  ["mcp tool", mcpToolName("github", "create_issue"), ToolIconKind.Other],
  ["unknown name", "something_new", ToolIconKind.Other],
])("tool %s has kind %s", (_label, name, kind) => {
  expect(toolKindOf(name)).toBe(kind);
});

const SHELL = {};
test.each<[string, string, object | null, ToolPresentationOutcome, ToolIconKind]>([
  ["a succeeded read", BuiltinTool.FileRead, null, ok, ToolIconKind.Read],
  ["a running search", BuiltinTool.Grep, null, { status: "running" }, ToolIconKind.Search],
  ["a pending edit", BuiltinTool.FileWrite, null, { status: "pending" }, ToolIconKind.Edit],
  ["a shell call", BuiltinTool.Bash, SHELL, ok, ToolIconKind.Shell],
  ["a failed read", BuiltinTool.FileRead, null, { status: "failed", detail: null }, ToolIconKind.Alert],
  ["a failed shell call", BuiltinTool.Bash, SHELL, { status: "failed", detail: "exit 3" }, ToolIconKind.Alert],
  ["a denied edit", BuiltinTool.FileWrite, null, { status: "denied" }, ToolIconKind.Alert],
  ["a cancelled shell call", BuiltinTool.Bash, SHELL, { status: "failed", detail: CANCELLED_DETAIL }, ToolIconKind.Warning],
  ["a tool waiting for approval", BuiltinTool.FileWrite, null, { status: "awaiting_approval" }, ToolIconKind.Ask],
  ["a waiting shell call", BuiltinTool.Bash, SHELL, { status: "awaiting_approval" }, ToolIconKind.Ask],
])("%s", (_label, name, shell, outcome, kind) => {
  expect(toolIconKindOf(name, shell, outcome)).toBe(kind);
});

test.each<[string, ToolIconKind[], ToolIconKind]>([
  ["no rows", [], ToolIconKind.Other],
  ["one kind", [ToolIconKind.Read, ToolIconKind.Read], ToolIconKind.Read],
  ["mixed kinds", [ToolIconKind.Read, ToolIconKind.Shell], ToolIconKind.Mixed],
])("a group of %s", (_label, kinds, kind) => {
  expect(toolGroupIconKind(kinds)).toBe(kind);
});

test("every kind has an icon", () => {
  for (const kind of Object.values(ToolIconKind)) expect(TOOL_ICONS[kind]).toBeDefined();
});
