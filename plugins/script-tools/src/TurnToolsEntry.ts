import type { ScriptToolListing } from "@agent-harness/plugin-sdk";
import { getScriptToolsBindings } from "./HostBindings";
import type { TurnToolRow, TurnToolsQuery, TurnToolsResult } from "@agent-harness/plugin-sdk";

import { buildScriptTurnTools } from "./Exposure";
import type { IExecuteDeps } from "./Execute";
import { listTools } from "./Scopes";
import { lifecycleOf } from "./State";
import type { IToolRoots } from "./Scopes";

export interface IScriptTurnToolsDeps {
  readonly deps: IExecuteDeps;
  readonly rootsOf: (conversationId: string | null) => IToolRoots;
  readonly sessionFolder: (conversationId: string | null) => string | null;
  readonly gateRegistered: () => boolean;
}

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

export function listedToolsOf(roots: IToolRoots): ScriptToolListing[] {
  return listTools(roots).tools.flatMap((entry): ScriptToolListing[] =>
    entry.tool === null
      ? []
      : [{ name: entry.name, description: entry.tool.manifest.description, access: entry.tool.manifest.permissions.access, scope: entry.scope, skill: entry.tool.manifest.skill ?? null, state: lifecycleOf(entry).kind }],
  );
}

const rowsOf = (roots: IToolRoots): TurnToolRow[] => {
  const { SCRIPT_TOOL_PREFIX } = getScriptToolsBindings();
  return listedToolsOf(roots).map((one) => ({ ...one, name: `${SCRIPT_TOOL_PREFIX}${one.name}` }));
};

export function scriptTurnToolsList(own: Pick<IScriptTurnToolsDeps, "rootsOf">): (query: TurnToolsQuery) => readonly TurnToolRow[] {
  return (query) => {
    try {
      if ("sessionId" in query) {
        return rowsOf(own.rootsOf(query.sessionId.replaceAll("-", "")));
      }
      const userDir = own.rootsOf(null).userDir;
      if ("projectRoot" in query) {
        return rowsOf({ userDir, projectRoot: query.projectRoot });
      }
      const byName = new Map<string, TurnToolRow>();
      for (const root of [null, ...query.projectRoots]) {
        for (const row of rowsOf({ userDir, projectRoot: root })) {
          const known = byName.get(row.name);
          if (known === undefined || (known.scope === "user" && row.scope === "project")) {
            byName.set(row.name, row);
          }
        }
      }
      return [...byName.values()].sort((left, right) => left.name.localeCompare(right.name));
    } catch {
      return [];
    }
  };
}
