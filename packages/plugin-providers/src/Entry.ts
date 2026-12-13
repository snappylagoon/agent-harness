import type { IProviderEntry } from "@agent-harness/kernel";

import type { IAiBinding } from "@agent-harness/core/Execution";
import type { AiProvider } from "@agent-harness/core/models/Catalogue";

/** A `providers` registry entry over an existing binding: the provider row it serves and a (memoised) binding factory. */
export interface IBindingProviderEntry extends IProviderEntry<IAiBinding> {
  readonly provider: AiProvider;
  factory(): IAiBinding;
}

/** Builds the binding on first use only, so an unused provider touches no SDK, network or environment. */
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
