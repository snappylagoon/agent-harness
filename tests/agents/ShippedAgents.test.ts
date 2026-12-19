import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { AgentShellProfile, ISSUE_TOOL_NAMES, SCRIPT_TOOL_NAMES, parseAgentYaml } from "@agent-harness/core";
import type { AgentDefinition } from "@agent-harness/core";
import { BuiltinTool } from "@agent-harness/agent";
import { ASK_USER_QUESTION } from "@agent-harness/agent/tools/Ask";
import { CANDIDATE_TOOLS, PROCESS_TOOLS } from "@agent-harness/agent/tools/BuiltinNames";
import { SKILL_READ_TOOL, SKILL_WRITE_TOOL } from "@agent-harness/plugin-skills/Authored";
import { UI_PLUGIN_TOOLS } from "@agent-harness/protocol/wire";

// The agents the app ships (`config/agents/`, docs/AGENTS.md): each file reads, and the four workspace agents keep their guarantees.

const FOLDER = join(import.meta.dir, "..", "..", "config", "agents");
const SUFFIX = ".agent.yaml";
const files = readdirSync(FOLDER).filter((name) => name.endsWith(SUFFIX));

const shipped = new Map<string, AgentDefinition>();
for (const file of files) {
  const parsed = parseAgentYaml(readFileSync(join(FOLDER, file), "utf8"));
  if (parsed.ok) {
    shipped.set(parsed.definition.agent, parsed.definition);
  }
}
const agent = (name: string): AgentDefinition => {
  const found = shipped.get(name);
  if (found === undefined) {
    throw new Error(`no shipped agent ${name}`);
  }
  return found;
};

const WRITERS: readonly string[] = [BuiltinTool.FileWrite, BuiltinTool.MoveFile];
const READERS = ["explorer", "reviewer"];

describe("the shipped agents", () => {
  test.each(files)("%s parses", (file) => {
    const parsed = parseAgentYaml(readFileSync(join(FOLDER, file), "utf8"));
    expect(parsed.ok ? [] : parsed.errors).toEqual([]);
    expect(parsed.ok && file === `${parsed.definition.agent}${SUFFIX}`).toBe(true);
  });

  test.each(READERS)("%s is read-only: profile, no MCP, no writer tool", (name) => {
    const definition = agent(name);
    expect(definition.shell_profile).toBe(AgentShellProfile.ReadOnly);
    expect(definition.mcp).toBeUndefined();
    expect(definition.tools?.access).toBe("read");
    expect(definition.tools?.enabled).toContain(BuiltinTool.Bash);
    expect((definition.tools?.enabled ?? []).filter((tool) => WRITERS.includes(tool))).toEqual([]);
  });

  test.each(["git push*", "gh pr merge*", "curl*", "rm*", "* > *"])("explorer and reviewer deny %s", (rule) => {
    for (const name of READERS) {
      expect(agent(name).deny_commands).toContain(rule);
    }
  });

  test.each(["git push*", "git * --force*", "git * -f", "git reset --hard*", "git clean*", "git checkout main*", "git switch main*", "git branch -D*", "git worktree remove*", "rm -rf*", "rm -fr*", "rm -r *", "sudo*", "gh pr merge*", "gh api*", "gh auth*", "curl*", "wget*"])("core-builder denies %s", (rule) => {
    expect(agent("core-builder").deny_commands).toContain(rule);
  });

  test("reviewer is read-only and cannot write issues (issue_read/issue_review come from task-board plugin)", () => {
    expect([...(agent("reviewer").tools?.enabled ?? [])].sort()).toEqual(["agent_ask_parent", "agent_session", "bash"]);
    expect(agent("reviewer").tools?.enabled).not.toContain("issue_write");
  });

  test("core-builder writes (no shell profile) and nobody delegates to it", () => {
    expect(agent("core-builder").shell_profile).toBeUndefined();
    expect(agent("orchestrator").delegates).not.toContain("core-builder");
  });

  test("the orchestrator delegates to exactly the other three and is not read-only", () => {
    const orchestrator = agent("orchestrator");
    expect([...(orchestrator.delegates ?? [])].sort()).toEqual(["builder", "explorer", "reviewer"]);
    expect(orchestrator.delegates).not.toContain("orchestrator");
    expect(orchestrator.shell_profile).toBeUndefined();
    for (const name of orchestrator.delegates ?? []) {
      expect(shipped.has(name)).toBe(true);
    }
  });

  test("the orchestrator instructions stay within the 200 word coordination budget", () => {
    expect(agent("orchestrator").instructions!.trim().split(/\s+/).length).toBeLessThanOrEqual(200);
  });

  test.each(files)("%s names only tools a default install mounts (bash, the two file tools (file_read, file_write), the issue tools, the delegate-talk tools, the ui_plugin_read and ui_plugin_write tools, the script tools (tool_read, tool_write, tool_run: the builder lists them) and skill_read and skill_write (the desktop app mounts them) and the process, log and candidate tools a self-editing agent selects by name), so the Agents tab shows nothing missing", (file) => {
    const parsed = parseAgentYaml(readFileSync(join(FOLDER, file), "utf8"));
    const mounted: readonly string[] = [BuiltinTool.Bash, BuiltinTool.FileRead, BuiltinTool.FileWrite, SKILL_READ_TOOL, SKILL_WRITE_TOOL, ...ISSUE_TOOL_NAMES, ...Object.values(UI_PLUGIN_TOOLS), ...Object.values(SCRIPT_TOOL_NAMES), ...PROCESS_TOOLS, ...CANDIDATE_TOOLS, "agent_message", "agent_session", "agent_ask_parent", ASK_USER_QUESTION];
    expect((parsed.ok ? (parsed.definition.tools?.enabled ?? []) : []).filter((tool) => !mounted.includes(tool))).toEqual([]);
  });
});
