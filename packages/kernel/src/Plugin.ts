import type { Context } from "@deepseek-ai/cordis";

import { parseCapability } from "./Capabilities";

/** The service keys a plugin may depend on. */
export type ServiceKey = keyof Context & string;

/** Plain data: what a plugin says it will use of `ctx.data`. The data service records what it actually declares. */
export interface IPluginDataDeclaration {
  readonly collections: readonly string[];
  readonly files?: boolean | { readonly maxBytes?: number };
  readonly vectors?: boolean;
}

export interface IPluginDefinition<TOptions> {
  /** Shown in snapshots and logs. */
  readonly name: string;
  /**
   * Services this plugin needs. Cordis waits until all are provided, re-applies the plugin when one is replaced, and
   * disposes it when one goes away. Inject is all-required; for "use it if present" leave the key out and call
   * `ctx.get("key")` (undefined when absent).
   */
  readonly inject?: readonly ServiceKey[];
  /** What the plugin will use of `ctx.data` (plain data). */
  readonly data?: IPluginDataDeclaration;
  /**
   * The capabilities the plugin asks for, as wire strings (`contribute_tools`, `data:notes`, `fs:/work:read`;
   * docs/PLUGIN_CAPABILITIES.md). The `data` declaration is folded in as `data:<collection>`, `files` and `vectors`.
   * Default closed: a capability that is declared but not granted is not available.
   */
  readonly capabilities?: readonly string[];
  /** Mount: register entries, listeners, services. Everything done through `ctx` is undone on disposal. */
  apply(ctx: Context, options: TOptions): void | Promise<void>;
}

export interface IPlugin<TOptions> {
  readonly name: string;
  readonly inject?: ServiceKey[];
  readonly data?: IPluginDataDeclaration;
  readonly capabilities?: readonly string[];
  apply(ctx: Context, options: TOptions): void | Promise<void>;
}

/** A typed plugin object, in the shape a module exports (`export default definePlugin({...})`) and Cordis loads. */
export function definePlugin<TOptions = Record<string, never>>(definition: IPluginDefinition<TOptions>): IPlugin<TOptions> {
  for (const wire of definition.capabilities ?? []) {
    const parsed = parseCapability(wire);
    if (!parsed.ok) {
      throw new Error(`plugin "${definition.name}": invalid capability "${wire}": ${parsed.reason}`);
    }
  }
  return {
    name: definition.name,
    ...(definition.inject === undefined ? {} : { inject: [...definition.inject] }),
    ...(definition.data === undefined ? {} : { data: definition.data }),
    ...(definition.capabilities === undefined ? {} : { capabilities: [...definition.capabilities] }),
    apply: definition.apply,
  };
}
