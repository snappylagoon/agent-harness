import type { IProviderEntry } from "@agent-harness/kernel";

import type { IAiBinding } from "@agent-harness/core/Execution";
import type { AiProvider } from "@agent-harness/core/models/Catalogue";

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
