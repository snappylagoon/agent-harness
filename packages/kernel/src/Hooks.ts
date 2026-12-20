import type { Context } from "@deepseek-ai/cordis";

import type { IHookEntry } from "./Services";

export const HOOK_TIMEOUT_MS = { default: 2000, max: 5000 } as const;

export interface IPluginHookSpec extends IHookEntry {
  readonly id: string;
}

export function registerHook(ctx: Context, spec: IPluginHookSpec): () => void {
  const row = (ctx.fiber as { entry?: { id: string } }).entry?.id ?? "host";
  const local = spec.id.replace(/^(?:plugin|builtin):/, "");
  const id = `plugin:${row}:${local}`;
  const entry: IHookEntry = {
    event: spec.event,
    kind: spec.kind,
    ...(spec.matcher === undefined ? {} : { matcher: spec.matcher }),
    handler: spec.handler,
    timeoutMs: Math.min(Math.max(1, spec.timeoutMs ?? HOOK_TIMEOUT_MS.default), HOOK_TIMEOUT_MS.max),
    failure: spec.kind === "gate" ? "closed" : (spec.failure ?? "open"),
  };
  return ctx.hooks.register(id, entry, ctx);
}
