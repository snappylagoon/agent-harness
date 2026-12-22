import { describe, expect, test } from "bun:test";

import { PaneKind } from "@agent-harness/app/features/layout/Constants";
import { AgentRole, COUNCIL_ICON, PANE_ICON, tabIconOf } from "@agent-harness/app/features/layout/TabIcons";

describe("dock tab icons", () => {
  test.each(Object.values(PaneKind))("pane kind %s has an icon", (kind) => {
    expect(tabIconOf(kind)).toBe(PANE_ICON[kind]);
  });

  test("the roles, the plain chat and the file have five different icons", () => {
    const icons = [...Object.values(AgentRole).map((role) => tabIconOf(PaneKind.Chat, role)), tabIconOf(PaneKind.Chat), tabIconOf(PaneKind.File)];
    expect(new Set(icons).size).toBe(icons.length);
  });

  test.each([undefined, "default", "code-reviewer"])("agent %p falls back to the chat icon", (agent) => {
    expect(tabIconOf(PaneKind.Chat, agent)).toBe(PANE_ICON[PaneKind.Chat]);
  });

  test("an agent role only changes a chat tab", () => {
    expect(tabIconOf(PaneKind.File, AgentRole.Builder)).toBe(PANE_ICON[PaneKind.File]);
  });

  test.each([[PaneKind.Chat, COUNCIL_ICON], [PaneKind.File, PANE_ICON[PaneKind.File]]])("a council session on a %s pane shows %p", (kind, icon) => {
    expect(tabIconOf(kind, AgentRole.Builder, true)).toBe(icon);
  });
});
