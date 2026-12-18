import type { Context } from "@deepseek-ai/cordis";

import type { IHookEntry } from "./Services";

/** The timeout of a plugin hook: the default when it names none, and the hard maximum. */
export const HOOK_TIMEOUT_MS = { default: 2000, max: 5000 } as const;

/** What a plugin hands to `registerHook`. `builtin` is not part of it: a plugin that sends one has it dropped, only the host mints builtin hooks. */
export interface IPluginHookSpec extends IHookEntry {
  /** Local id; the registry id is `plugin:<row>:<id>`. */
  readonly id: string;
}

/**
 * Register a plugin hook in the `hooks` registry for the life of `ctx` (it goes when the plugin unmounts).
 * The id gets exactly one `plugin:<row>:` prefix; `builtin` is dropped; a gate always fails closed; the timeout is at most 5000 ms.
 * The handler gets `call.lookups`: read-only host lookups (issues, session, project) bound to the payload's session; each call
 * needs `hooks_observe` or `hooks_gate` (throws `capability_denied`), checked at call time.
 * The registry gate needs `hooks_gate` for a gate and `hooks_observe` or `hooks_gate` for an observer (throws `capability_denied`).
 */
export function registerHook(ctx: Context, spec: IPluginHookSpec): () => void {
  const row = (ctx.fiber as { entry?: { id: string } }).entry?.id ?? "host";
  const local = spec.id.replace(/^(?:plugin|builtin):/, "");
  const id = `plugin:${row}:${local}`;
  // the capability check is the registry gate (Boot): a plugin row with no grant is refused at `register`, a gate needs hooks_gate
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
