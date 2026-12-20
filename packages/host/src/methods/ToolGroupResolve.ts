
import { fnmatchCase } from "@agent-harness/agent";
import { TOOL_TOPICS, ToolGroupKind, ToolGroupPrefix, toolTopicOf } from "@agent-harness/core";

export type GroupedTool = {
  readonly name: string;
  readonly access: "read" | "write";
  readonly plugin: string | null;
  readonly server: string | null;
};

export type ToolGroupDefinition = {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly kind: ToolGroupKind;
  readonly members: readonly string[];
};

const derived = (id: string, name: string, description: string, members: readonly string[]): ToolGroupDefinition => ({ id, name, description, kind: ToolGroupKind.Derived, members });

export function deriveToolGroups(tools: readonly GroupedTool[]): ToolGroupDefinition[] {
  const byTopic = new Map<string, string[]>();
  const byServer = new Map<string, string[]>();
  for (const tool of tools) {
    if (tool.server !== null) {
      byServer.set(tool.server, [...(byServer.get(tool.server) ?? []), tool.name]);
    } else {
      const topic = toolTopicOf(tool.name);
      byTopic.set(topic, [...(byTopic.get(topic) ?? []), tool.name]);
    }
  }
  const topics = TOOL_TOPICS.filter((row) => byTopic.has(row.topic)).map((row) => derived(`${ToolGroupPrefix.Topic}${row.topic}`, row.name, row.description, byTopic.get(row.topic)!));
  const servers = [...byServer]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([server, names]) => derived(`${ToolGroupPrefix.Mcp}${server}`, server, `The tools of the ${server} MCP server`, names));
  return [...topics, ...servers];
}

const isPattern = (member: string): boolean => /[*?[]/.test(member);

export function resolveGroupMembers(members: readonly string[], toolNames: readonly string[]): string[] {
  const exact = new Set(members.filter((member) => !isPattern(member)));
  const patterns = members.filter(isPattern);
  return toolNames.filter((name) => exact.has(name) || patterns.some((pattern) => fnmatchCase(name, pattern)));
}

export function groupIdsByTool(tools: readonly GroupedTool[], custom: readonly Pick<ToolGroupDefinition, "id" | "members">[]): Map<string, string[]> {
  const names = tools.map((tool) => tool.name);
  const byTool = new Map<string, Set<string>>(names.map((name) => [name, new Set<string>()]));
  for (const group of [...deriveToolGroups(tools), ...custom]) {
    for (const name of resolveGroupMembers(group.members, names)) {
      byTool.get(name)?.add(group.id);
    }
  }
  return new Map([...byTool].map(([name, ids]) => [name, [...ids].sort((a, b) => a.localeCompare(b))]));
}
