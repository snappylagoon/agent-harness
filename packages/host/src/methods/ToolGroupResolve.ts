/**
 * The pure part of the tool groups (docs/TOOL_GROUPS.md): the derived groups of a registry, the resolution of a member list, and the groups
 * each tool belongs to. Kept apart from `ToolGroups.ts` (which lists tools) so `tools.list` can use it without an import cycle.
 */

import { fnmatchCase } from "@agent-harness/agent";
import { TOOL_TOPICS, ToolGroupKind, ToolGroupPrefix, toolTopicOf } from "@agent-harness/core";

/** The part of a tool a group is built from. */
export type GroupedTool = {
  readonly name: string;
  readonly access: "read" | "write";
  readonly plugin: string | null;
  readonly server: string | null;
};

/** A group before it is resolved: its members as written. */
export type ToolGroupDefinition = {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly kind: ToolGroupKind;
  readonly members: readonly string[];
};

const derived = (id: string, name: string, description: string, members: readonly string[]): ToolGroupDefinition => ({ id, name, description, kind: ToolGroupKind.Derived, members });

/**
 * The derived groups of a registry: one per topic a tool is for (`TOOL_TOPICS`, in its order; a tool no row names is in "Other") and one per
 * MCP server, named after it, which holds that server's tools only. Access (read or write) is no group: it is the tools' own `access`, a filter.
 * Empty groups are left out; the topics come first, the servers by name.
 */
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

/** The tool names a member list resolves to: an exact name that is mounted, or every name a pattern matches; unique, in the registry's order. */
export function resolveGroupMembers(members: readonly string[], toolNames: readonly string[]): string[] {
  const exact = new Set(members.filter((member) => !isPattern(member)));
  const patterns = members.filter(isPattern);
  return toolNames.filter((name) => exact.has(name) || patterns.some((pattern) => fnmatchCase(name, pattern)));
}

/** For each tool name the ids of the groups it belongs to (the derived ones and the given custom ones), unique and sorted by id. */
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
