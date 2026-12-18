import { dockScope } from "../layout/useDockKeys";
import { getLayout } from "../layout/LayoutStore";
import { PaneKind } from "../layout/Constants";

/** The sessions of the chat panes on screen, at most 16: where a computer grant can be. */
export function dockChatSessionIds(): readonly string[] {
  const scope = dockScope();
  if (scope === null) return [];
  return [...new Set(Object.values(getLayout(scope).panes).flatMap((p) => (p.kind === PaneKind.Chat && p.sessionId ? [p.sessionId] : [])))].slice(0, 16);
}
