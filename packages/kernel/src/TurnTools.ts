import type { Context } from "@deepseek-ai/cordis";

import type { ITurnToolsEntry } from "./Services";

// `TurnServices` (Services.ts) is the never-list boundary: a turn-tools factory gets the session id, the turn id, the abort signal and a log
// line, and nothing else. No host, kernel root, dispatcher, approval answer or credential reaches a plugin tool through it.

/** What a plugin hands to `registerTurnTools`. */
export interface IPluginTurnToolsSpec extends ITurnToolsEntry {
  /** Local id; the registry id is `plugin:<row>:<id>`. */
  readonly id: string;
}

/**
 * Register a plugin's per-turn tools in the `turnTools` registry for the life of `ctx` (they go when the plugin unmounts).
 * The id gets exactly one `plugin:<row>:` prefix (a given `plugin:` or `builtin:` prefix is stripped). The registry gate needs `turn_tools`
 * (throws `capability_denied`; default closed).
 */
export function registerTurnTools(ctx: Context, spec: IPluginTurnToolsSpec): () => void {
  const row = (ctx.fiber as { entry?: { id: string } }).entry?.id ?? "host";
  const id = `plugin:${row}:${spec.id.replace(/^(?:plugin|builtin):/, "")}`;
  return ctx.turnTools.register(id, { factory: spec.factory, ...(spec.list === undefined ? {} : { list: spec.list }) }, ctx);
}
