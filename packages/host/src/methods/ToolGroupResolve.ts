/**
 * The pure part of the tool groups (docs/TOOL_GROUPS.md): the derived groups of a registry, the resolution of a member list, and the groups
 * each tool belongs to. Kept apart from `ToolGroups.ts` (which lists tools) so `tools.list` can use it without an import cycle.
 */

import { fnmatchCase } from "@agent-harness/agent";
import { ToolGroupAccessId, ToolGroupKind, ToolGroupPrefix } from "@agent-harness/core";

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

/** The derived groups of a registry: a plugin's tools, an MCP server's tools, and the read and the write tools. Empty ones are left out; by id. */
export function deriveToolGroups(tools: readonly GroupedTool[]): ToolGroupDefinition[] {
  const byPlugin = new Map<string, string[]>();
  const byServer = new Map<string, string[]>();
  const byAccess = { read: [] as string[], write: [] as string[] };
  for (const tool of tools) {
    if (tool.plugin !== null) {
      byPlugin.set(tool.plugin, [...(byPlugin.get(tool.plugin) ?? []), tool.name]);
    }
    if (tool.server !== null) {
      byServer.set(tool.server, [...(byServer.get(tool.server) ?? []), tool.name]);
    }
    byAccess[tool.access].push(tool.name);
  }
  const groups: ToolGroupDefinition[] = [
    ...[...byPlugin].map(([plugin, names]) => derived(`${ToolGroupPrefix.Plugin}${plugin}`, plugin, `The tools of the ${plugin} plugin`, names)),
    ...[...byServer].map(([server, names]) => derived(`${ToolGroupPrefix.Mcp}${server}`, server, `The tools of the ${server} MCP server`, names)),
  ];
  if (byAccess.read.length > 0) {
    groups.push(derived(ToolGroupAccessId.Read, "read", "The tools that only read", byAccess.read));
  }
  if (byAccess.write.length > 0) {
    groups.push(derived(ToolGroupAccessId.Write, "write", "The tools that change something", byAccess.write));
  }
  return groups.sort((a, b) => a.id.localeCompare(b.id));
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
