import type { ScriptToolListing } from "@agent-harness/agent";
import { SCRIPT_TOOL_PREFIX } from "@agent-harness/core";
import type { TurnToolRow, TurnToolsQuery, TurnToolsResult } from "@agent-harness/kernel";

import { buildScriptTurnTools } from "./Exposure";
import type { IExecuteDeps } from "./Execute";
import { listTools } from "./Scopes";
import { lifecycleOf } from "./State";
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

/** Every tool of the roots that reads (a broken one has no manifest and is left out), with its lifecycle state; a disabled tool is listed. Bare names. */
export function listedToolsOf(roots: IToolRoots): ScriptToolListing[] {
  return listTools(roots).tools.flatMap((entry): ScriptToolListing[] =>
    entry.tool === null
      ? []
      : [{ name: entry.name, description: entry.tool.manifest.description, access: entry.tool.manifest.permissions.access, scope: entry.scope, skill: entry.tool.manifest.skill ?? null, state: lifecycleOf(entry).kind }],
  );
}

const rowsOf = (roots: IToolRoots): TurnToolRow[] => listedToolsOf(roots).map((one) => ({ ...one, name: `${SCRIPT_TOOL_PREFIX}${one.name}` }));

/**
 * The `list` the plugin hands to `registerTurnTools`, for display (it lists regardless of the gate). A session: the user scope plus its project.
 * `{projectRoot}`: the user scope plus that project. `{projectRoots}`: the user scope plus every project; a project row shadows a user row of the same name,
 * the first project that has a name keeps it, sorted by name. It never throws: a failure lists nothing.
 */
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
