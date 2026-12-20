import { pathFor } from "../../router/Router";
import { SESSION_ROUTE } from "../../screens/sessions/paths";
import { SessionPlacement, sessionDropPath } from "../navigation/Routes";


export const SubAgentOpen = { Here: "here", Right: "right", Below: "below" } as const;
export type SubAgentOpen = (typeof SubAgentOpen)[keyof typeof SubAgentOpen];

export const DEFAULT_SUB_AGENT_OPEN: SubAgentOpen = SubAgentOpen.Right;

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
