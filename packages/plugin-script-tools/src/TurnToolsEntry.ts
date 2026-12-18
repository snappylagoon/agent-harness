import type { TurnToolsResult } from "@agent-harness/kernel";

import { buildScriptTurnTools } from "./Exposure";
import type { IExecuteDeps } from "./Execute";
import { listTools } from "./Scopes";
import type { IToolRoots } from "./Scopes";

/** What the turn tools entry reads from the plugin (the closures of `apply`). */
export interface IScriptTurnToolsDeps {
  readonly deps: IExecuteDeps;
  readonly rootsOf: (conversationId: string | null) => IToolRoots;
  readonly sessionFolder: (conversationId: string | null) => string | null;
  /** True while the gate hook is registered: without the gate no script tool is offered. */
  readonly gateRegistered: () => boolean;
}

/**
 * The factory the plugin hands to `registerTurnTools`: every active tool of both scopes as `script___<name>`, read from disk at each turn start.
 * Nothing is offered while the gate is not registered. It never throws: a failure offers nothing.
 */
export function scriptTurnToolsFactory(own: IScriptTurnToolsDeps): (session: { readonly id: string }) => TurnToolsResult | undefined {
  return (session) => {
    try {
      if (!own.gateRegistered()) {
        return undefined;
      }
      const conversationId = session.id.replaceAll("-", "");
      const roots = own.rootsOf(conversationId);
      const tools = buildScriptTurnTools(listTools(roots), own.deps, { projectRoot: roots.projectRoot, cwd: own.sessionFolder(conversationId) });
      return tools === undefined ? undefined : { tools: tools as unknown as TurnToolsResult["tools"] };
    } catch {
      return undefined;
    }
  };
}
