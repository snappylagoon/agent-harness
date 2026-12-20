
import { ToolGroupKind } from "../../../../../packages/core/src/ToolGroups";

import { formatTokens } from "../../lib/Format";

export type GroupInfo = { readonly id: string; readonly name: string; readonly kind: ToolGroupKind };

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

export function sectionLabel(section: Pick<ToolSection, "member_count" | "enabled_count" | "tokens">): string {
  return `${section.enabled_count} / ${section.member_count} enabled, ~${formatTokens(section.tokens)} tokens`;
}
