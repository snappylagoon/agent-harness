import type { Context } from "@deepseek-ai/cordis";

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
  /** Mount: register entries, listeners, services. Everything done through `ctx` is undone on disposal. */
  apply(ctx: Context, options: TOptions): void | Promise<void>;
}

export interface IPlugin<TOptions> {
  readonly name: string;
  readonly inject?: ServiceKey[];
  readonly data?: IPluginDataDeclaration;
  apply(ctx: Context, options: TOptions): void | Promise<void>;
}

/** A typed plugin object, in the shape a module exports (`export default definePlugin({...})`) and Cordis loads. */
export function definePlugin<TOptions = Record<string, never>>(definition: IPluginDefinition<TOptions>): IPlugin<TOptions> {
  return {
    name: definition.name,
    ...(definition.inject === undefined ? {} : { inject: [...definition.inject] }),
    ...(definition.data === undefined ? {} : { data: definition.data }),
    apply: definition.apply,
  };
}
