// The pure part of the grouped view of the Tools tab (docs/TOOL_GROUPS.md): the tools sorted into the sections of their groups.

import { ToolGroupKind } from "../../../../../packages/core/src/ToolGroups";

import { formatTokens } from "../../lib/Format";

/** What a group is to the view: the wire's `ToolGroupView` without what the sections work out themselves. */
export type GroupInfo = { readonly id: string; readonly name: string; readonly kind: ToolGroupKind };

/** A tool as the sections need it: `groups` holds the ids of the groups it is in. */
export type GroupedTool = { readonly name: string; readonly enabled: boolean; readonly tokens: number; readonly groups: readonly string[] };

export type ToolSection<T extends GroupedTool = GroupedTool> = {
  readonly id: string;
  readonly name: string;
  readonly kind: ToolGroupKind;
  readonly member_count: number;
  readonly enabled_count: number;
  readonly tokens: number;
  readonly tools: readonly T[];
};

/**
 * The sections, custom groups first and then derived ones, each in the order given (a group with no tool shows too, as an empty
 * section). A tool in several groups is in each. `selected` (a group id) keeps that one section; null is the All view.
 */
export function groupTools<T extends GroupedTool>(tools: readonly T[], groups: readonly GroupInfo[], selected: string | null = null): ToolSection<T>[] {
  const ordered = [...groups.filter((g) => g.kind === ToolGroupKind.Custom), ...groups.filter((g) => g.kind === ToolGroupKind.Derived)];
  return ordered
    .filter((group) => selected === null || group.id === selected)
    .map((group) => {
      const members = tools.filter((tool) => tool.groups.includes(group.id));
      return {
        id: group.id,
        name: group.name,
        kind: group.kind,
        member_count: members.length,
        enabled_count: members.filter((tool) => tool.enabled).length,
        tokens: members.reduce((sum, tool) => sum + tool.tokens, 0),
        tools: members,
      };
    });
}

/** The heading of a section: `3 / 5 enabled, ~1.2k tokens`. */
export function sectionLabel(section: Pick<ToolSection, "member_count" | "enabled_count" | "tokens">): string {
  return `${section.enabled_count} / ${section.member_count} enabled, ~${formatTokens(section.tokens)} tokens`;
}
