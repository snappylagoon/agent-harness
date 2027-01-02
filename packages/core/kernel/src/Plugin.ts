import type { Context } from "@deepseek-ai/cordis";

import { parseCapability } from "./Capabilities";

export type ServiceKey = keyof Context & string;

export interface IPluginDataDeclaration {
  readonly collections: readonly string[];
  readonly files?: boolean | { readonly maxBytes?: number };
  readonly vectors?: boolean;
}

export interface IPluginDefinition<TOptions> {
  readonly name: string;
  readonly inject?: readonly ServiceKey[];
  readonly data?: IPluginDataDeclaration;
  readonly capabilities?: readonly string[];
  apply(ctx: Context, options: TOptions): void | Promise<void>;
}

export interface IPlugin<TOptions> {
  readonly name: string;
  readonly inject?: ServiceKey[];
  readonly data?: IPluginDataDeclaration;
  readonly capabilities?: readonly string[];
  apply(ctx: Context, options: TOptions): void | Promise<void>;
}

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
