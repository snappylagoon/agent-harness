import type { IProviderEntry } from "@agent-harness/plugin-sdk";

import type { IAiBinding, AiProvider } from "@agent-harness/plugin-sdk";

export interface IBindingProviderEntry extends IProviderEntry<IAiBinding> {
  readonly provider: AiProvider;
  factory(): IAiBinding;
}

export function bindingEntry(provider: AiProvider, build: () => IAiBinding, description?: string): IBindingProviderEntry {
  let binding: IAiBinding | undefined;
  return {
    provider,
    ...(description === undefined ? {} : { description }),
    factory: () => (binding ??= build()),
  };
}

export function isBindingEntry(entry: IProviderEntry): entry is IBindingProviderEntry {
  return typeof (entry as Partial<IBindingProviderEntry>).provider === "object";
}
