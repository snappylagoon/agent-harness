import type { Context, IModelEntry } from "@agent-harness/kernel";

import { AiClient, type IAiBinding, type AiLab, type AiLabModel, type AiProvider, type AiProviderModel } from "@agent-harness/core";
import { DESCRIBERS } from "@agent-harness/core/bindings/index";
import { AiModelSource, InMemoryCatalogue } from "@agent-harness/core/models/Catalogue";
import type { Describe, Discover, IAiCatalogue } from "@agent-harness/core/models/Catalogue";
import type { IModelCatalogueEntry } from "@agent-harness/plugin-models/Entry";
import { isBindingEntry } from "./Entry";
import type { IBindingProviderEntry } from "./Entry";

export interface IResolvedModel {
  /** The registry id of the model (`<provider>:<id>`). */
  readonly id: string;
  readonly model: IModelEntry;
  readonly providerId: string;
  readonly provider: IBindingProviderEntry;
  /** The provider's binding (built on first use). */
  binding(): IAiBinding;
}

function modelOf(ctx: Context, id: string): { readonly id: string; readonly entry: IModelEntry } | undefined {
  const direct = ctx.models.get(id);
  if (direct !== undefined) {
    return { id, entry: direct };
  }
  // a catalogue key (`sonnet55`) names a model too
  const byKey = ctx.models.list().find((row) => (row.entry as IModelCatalogueEntry).key === id);
  return byKey === undefined ? undefined : { id: byKey.id, entry: byKey.entry };
}

/**
 * Given a model id (its address `<provider>:<id>`, or a catalogue key), the provider binding, through the registries only.
 * Throws when the model is not in `models`, or its provider is not in `providers` (the message names which).
 */
export function resolveModel(ctx: Context, id: string): IResolvedModel {
  const found = modelOf(ctx, id);
  if (found === undefined) {
    throw new Error(`model "${id}" is not registered in "models" (registered: ${ctx.models.ids().join(", ") || "none"})`);
  }
  const providerId = found.entry.provider;
  if (providerId === undefined) {
    throw new Error(`model "${found.id}" names no provider`);
  }
  const provider = ctx.providers.get(providerId);
  if (provider === undefined || !isBindingEntry(provider)) {
    throw new Error(
      `model "${found.id}" is served by provider "${providerId}", which is not registered in "providers" (registered: ${ctx.providers.ids().join(", ") || "none"})`,
    );
  }
  return { id: found.id, model: found.entry, providerId, provider, binding: () => provider.factory() };
}

type Discovering = IAiBinding & { discover?: (provider: AiProvider) => Promise<AiProviderModel[]> };

/** The catalogue as the registries hold it now: rebuilt (keeping discovery caches otherwise) when an entry is added, removed or replaced. */
class RegistryCatalogue implements IAiCatalogue {
  private snapshot: readonly unknown[] = [];

  private inner: InMemoryCatalogue | undefined;

  constructor(private readonly ctx: Context) {}

  private current(): InMemoryCatalogue {
    const providers = this.ctx.providers.list().filter((row) => isBindingEntry(row.entry));
    const models = this.ctx.models.list().filter((row) => (row.entry as Partial<IModelCatalogueEntry>).providerModel !== undefined);
    const seen = [...providers.flatMap((row) => [row.id, row.entry]), ...models.flatMap((row) => [row.id, row.entry])];
    if (this.inner !== undefined && seen.length === this.snapshot.length && seen.every((one, index) => one === this.snapshot[index])) {
      return this.inner;
    }
    const bindings = new Map<string, IBindingProviderEntry>(providers.map((row) => [row.id, row.entry as IBindingProviderEntry]));
    const values: AiProvider[] = [...bindings.values()].map((entry) => entry.provider);
    const discoverers: Record<string, Discover> = {};
    const describers: Record<string, Describe> = {};
    for (const provider of values) {
      if (provider.modelSource === AiModelSource.Discovered) {
        discoverers[provider.id] = async (p) => {
          const binding: Discovering = bindings.get(p.id)!.factory();
          if (typeof binding.discover !== "function") {
            throw new TypeError(`provider '${p.id}' is discovered, but its binding cannot discover`);
          }
          return binding.discover(p);
        };
      }
      const describe = Object.hasOwn(DESCRIBERS, provider.protocol) ? DESCRIBERS[provider.protocol] : undefined;
      if (describe !== undefined) {
        describers[provider.id] = describe;
      }
    }
    // a model whose provider is not (or no longer) registered resolves to nothing
    const providerModels = models
      .map((row) => (row.entry as IModelCatalogueEntry).providerModel)
      .filter((model) => bindings.has(model.providerId));
    // the labs and cards the entries carry, so a lab's layer reaches every real call
    const labs = new Map<string, AiLab>();
    const labModels = new Map<string, AiLabModel>();
    for (const row of models) {
      const entry = row.entry as IModelCatalogueEntry;
      if (entry.lab !== undefined) {
        labs.set(entry.lab.id, entry.lab);
      }
      if (entry.labModel !== undefined) {
        labModels.set(entry.labModel.id, entry.labModel);
      }
    }
    this.inner = new InMemoryCatalogue({
      providers: values,
      providerModels,
      labs: labs.values(),
      labModels: labModels.values(),
      discoverers,
      describers,
    });
    this.snapshot = seen;
    return this.inner;
  }

  provider(id: string) {
    return this.current().provider(id);
  }

  providerModel(wanted: AiProviderModel) {
    return this.current().providerModel(wanted);
  }

  labModel(id: string) {
    return this.current().labModel(id);
  }

  providers() {
    return this.current().providers();
  }

  providerModels(providerId: string) {
    return this.current().providerModels(providerId);
  }

  linksOf(cardId: string) {
    return this.current().linksOf(cardId);
  }
}

/** The catalogue over the registries (live: it follows mounts and unmounts). */
export function registryCatalogue(ctx: Context): IAiCatalogue {
  return new RegistryCatalogue(ctx);
}

/**
 * An `AiClient` built from the registries alone: `client.text("fake:scripted", "hi")`. The catalogue and the bindings are
 * read live, so a swapped catalogue or an unmounted provider changes what the next call resolves.
 */
export function registryClient(ctx: Context): AiClient {
  return new AiClient(registryCatalogue(ctx), (provider) => {
    const entry = ctx.providers.require(provider.id);
    if (!isBindingEntry(entry)) {
      throw new Error(`provider "${provider.id}" is not a binding provider`);
    }
    return entry.factory();
    // a provider replaced since the binding was built is another entry: its binding is built again
  }, { bindingVersion: (provider) => ctx.providers.get(provider.id) });
}
