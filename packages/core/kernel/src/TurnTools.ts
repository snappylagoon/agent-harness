import type { Context } from "@deepseek-ai/cordis";

import type { ITurnToolsEntry } from "./Services";


export interface IPluginTurnToolsSpec extends ITurnToolsEntry {
  readonly id: string;
}

export function registerTurnTools(ctx: Context, spec: IPluginTurnToolsSpec): () => void {
  const row = (ctx.fiber as { entry?: { id: string } }).entry?.id ?? "host";
  const id = `plugin:${row}:${spec.id.replace(/^(?:plugin|builtin):/, "")}`;
  return ctx.turnTools.register(id, { factory: spec.factory, ...(spec.list === undefined ? {} : { list: spec.list }) }, ctx);
}
