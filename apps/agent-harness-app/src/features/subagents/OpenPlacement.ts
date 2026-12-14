import { pathFor } from "../../router/Router";
import { SESSION_ROUTE } from "../../screens/sessions/paths";
import { SessionPlacement, sessionDropPath } from "../navigation/Routes";

// Where a sub-agent row opens its session. The dock's own placement route does the work (`splitActive` in features/layout, the same path a drag to a pane
// edge takes), so a row never lays out panes itself: a session that is already open in a pane is focused instead of a second view.

export const SubAgentOpen = { Here: "here", Right: "right", Below: "below" } as const;
export type SubAgentOpen = (typeof SubAgentOpen)[keyof typeof SubAgentOpen];

/** What a click on the row does. */
export const DEFAULT_SUB_AGENT_OPEN: SubAgentOpen = SubAgentOpen.Right;

/** The route that opens `sessionId` as `open` says: in the focused pane, to its right, or below it. */
export function subAgentOpenPath(sessionId: string, open: SubAgentOpen): string {
  switch (open) {
    case SubAgentOpen.Here:
      return pathFor(SESSION_ROUTE, { id: sessionId });
    case SubAgentOpen.Right:
      return sessionDropPath(sessionId, SessionPlacement.Right);
    case SubAgentOpen.Below:
      return sessionDropPath(sessionId, SessionPlacement.Below);
    default: {
      const never: never = open;
      throw new Error(`unknown sub-agent placement ${String(never)}`);
    }
  }
}
