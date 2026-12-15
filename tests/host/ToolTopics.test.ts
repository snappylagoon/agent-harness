import { describe, expect, test } from "bun:test";

import { TOOL_TOPICS, ToolTopic, toolTopicOf } from "@agent-harness/core";
import { ASK_USER_QUESTION, BuiltinTool } from "@agent-harness/agent";
import { SKILLS_TOOL } from "@agent-harness/agent/SkillsTool";
import { MEMORY_SEARCH } from "@agent-harness/agent/tools/Memory";
import { DELEGATE_TALK_TOOL_NAMES } from "@agent-harness/core/DelegateTalk";
import { ISSUE_COMMENT, ISSUE_CREATE, ISSUE_LIST, ISSUE_UPDATE } from "@agent-harness/core/Issues";
import { browserToolDescriptions } from "@agent-harness/host/browser/Tools";
import { automationCatalogueDescriptions } from "@agent-harness/host/automation/CatalogueTools";
import { MCP_INSTALL_TOOL } from "@agent-harness/plugin-mcp/Install";
import { MODEL_CATALOGUE_TOOL, MODEL_EDIT_TOOL, MODEL_TEST_TOOL } from "@agent-harness/plugin-models/Tools";
import { PROMPT_EDIT_TOOL, PROMPT_GET_TOOL } from "@agent-harness/plugin-prompts/Tools";
import { SKILL_CREATE_TOOL } from "@agent-harness/plugin-skills/Authored";
import { UI_PLUGIN_TOOLS } from "@agent-harness/protocol/wire/UiPlugin";
import { FILE_LIST, FILE_READ } from "@agent-harness/sessions/FileTools";
import { MEMORY_READ, SESSION_READ, SESSION_SEARCH } from "@agent-harness/sessions/SearchTools";

// The semantic groups (docs/TOOL_GROUPS.md): every tool the product registers or offers per turn is named by one of them, not by "Other".

const REGISTERED: ReadonlyArray<readonly [ToolTopic, readonly string[]]> = [
  [ToolTopic.Files, [BuiltinTool.ListFiles, BuiltinTool.ReadFile, BuiltinTool.WriteFile, BuiltinTool.EditFile, BuiltinTool.MoveFile, BuiltinTool.Grep, BuiltinTool.Glob, FILE_LIST, FILE_READ]],
  [ToolTopic.Shell, [BuiltinTool.Bash, BuiltinTool.LogRead, BuiltinTool.ProcessStart, BuiltinTool.ProcessStop, BuiltinTool.ProcessList, BuiltinTool.ProcessStatus, BuiltinTool.TerminalOpen, BuiltinTool.TerminalList, BuiltinTool.TerminalRead, BuiltinTool.TerminalSend, BuiltinTool.TerminalWait, BuiltinTool.TerminalRun]],
  [ToolTopic.Candidates, [BuiltinTool.CandidateStart, BuiltinTool.CandidateStop, BuiltinTool.CandidateStatus, BuiltinTool.CandidateLogs, BuiltinTool.CandidateCall, BuiltinTool.CandidateView]],
  [ToolTopic.Browser, [BuiltinTool.HttpGet, ...Object.keys(browserToolDescriptions)]],
  [ToolTopic.Skills, [SKILLS_TOOL, SKILL_CREATE_TOOL]],
  [ToolTopic.Agents, DELEGATE_TALK_TOOL_NAMES],
  [ToolTopic.Sessions, [SESSION_SEARCH, SESSION_READ]],
  [ToolTopic.Memory, [MEMORY_SEARCH, MEMORY_READ]],
  [ToolTopic.Issues, [ISSUE_CREATE, ISSUE_UPDATE, ISSUE_LIST, ISSUE_COMMENT]],
  [ToolTopic.Models, [MODEL_CATALOGUE_TOOL, MODEL_EDIT_TOOL, MODEL_TEST_TOOL]],
  [ToolTopic.Prompts, [PROMPT_GET_TOOL, PROMPT_EDIT_TOOL]],
  [ToolTopic.UiPlugins, Object.values(UI_PLUGIN_TOOLS)],
  [ToolTopic.McpSetup, [MCP_INSTALL_TOOL]],
  [ToolTopic.Automation, Object.keys(automationCatalogueDescriptions)],
  [ToolTopic.Questions, [ASK_USER_QUESTION]],
  [ToolTopic.Utilities, [BuiltinTool.CurrentTime]],
];

describe("the semantic group of a registered tool", () => {
  test.each(REGISTERED.flatMap(([topic, names]) => names.map((name) => [name, topic] as const)))("%s is in %s", (name, topic) => {
    expect(toolTopicOf(name)).toBe(topic);
  });

  test("no registered tool falls to Other, and a tool the table does not know does", () => {
    expect(REGISTERED.some(([topic]) => topic === ToolTopic.Other)).toBe(false);
    expect(toolTopicOf("some_plugin_tool")).toBe(ToolTopic.Other);
  });

  test("the table has one row per topic, and an exact name is in one row only", () => {
    expect(TOOL_TOPICS.map((row) => row.topic)).toEqual(Object.values(ToolTopic));
    const names = TOOL_TOPICS.flatMap((row) => row.tools);
    expect(new Set(names).size).toBe(names.length);
  });
});
