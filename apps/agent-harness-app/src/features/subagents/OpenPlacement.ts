import { pathFor } from "../../router/Router";
import { SESSION_ROUTE } from "../../screens/sessions/paths";
import { SessionPlacement, sessionDropPath, sessionPaneRequestPath } from "../navigation/Routes";
import type { LayoutScope } from "../layout/Layout";


export const SubAgentOpen = { Here: "here", Right: "right", Below: "below" } as const;
export type SubAgentOpen = (typeof SubAgentOpen)[keyof typeof SubAgentOpen];

export const DEFAULT_SUB_AGENT_OPEN: SubAgentOpen = SubAgentOpen.Right;

export function subAgentOpenPath(sessionId: string, open: SubAgentOpen, scope?: LayoutScope): string {
  switch (open) {
    case SubAgentOpen.Here:
      return (scope && sessionPaneRequestPath(scope, [sessionId], SessionPlacement.Tab)) ?? pathFor(SESSION_ROUTE, { id: sessionId });
    case SubAgentOpen.Right:
      return (scope && sessionPaneRequestPath(scope, [sessionId], SessionPlacement.Right)) ?? sessionDropPath(sessionId, SessionPlacement.Right);
    case SubAgentOpen.Below:
      return (scope && sessionPaneRequestPath(scope, [sessionId], SessionPlacement.Below)) ?? sessionDropPath(sessionId, SessionPlacement.Below);
    default: {
      const never: never = open;
      throw new Error(`unknown sub-agent placement ${String(never)}`);
    }
  }
}
