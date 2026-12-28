import type { Context, IModelEntry } from "@agent-harness/plugin-sdk";

import { AiClient, type IAiBinding, type AiLab, type AiLabModel, type AiProvider, type AiProviderModel } from "@agent-harness/plugin-sdk";
import { GEMINI_GENERATE_CONTENT, OPENROUTER } from "@agent-harness/plugin-sdk";
import { AiModelSource, InMemoryCatalogue } from "@agent-harness/plugin-sdk";
import type { Describe, Discover, IAiCatalogue } from "@agent-harness/plugin-sdk";
import type { MetadataRefresh, ModelMetadataDiscovery } from "@agent-harness/plugin-sdk";
import type { IModelCatalogueEntry } from "./HostBindings";
import { providerDescribers } from "./HostBindings";
import { isBindingEntry } from "./Entry";
import type { IBindingProviderEntry } from "./Entry";

export interface IResolvedModel {
  readonly id: string;
  readonly model: IModelEntry;
  readonly providerId: string;
  readonly provider: IBindingProviderEntry;
  binding(): IAiBinding;
}

function modelOf(ctx: Context, id: string): { readonly id: string; readonly entry: IModelEntry } | undefined {
  const direct = ctx.models.get(id);
  if (direct !== undefined) {
    return { id, entry: direct };
  }
  const byKey = ctx.models.list().find((row) => (row.entry as IModelCatalogueEntry).key === id);
  return byKey === undefined ? undefined : { id: byKey.id, entry: byKey.entry };
}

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

class RegistryCatalogue implements IAiCatalogue {
  private snapshot: readonly unknown[] = [];

  private inner: InMemoryCatalogue | undefined;

  constructor(private readonly ctx: Context) {
    ctx.effect(() => () => this.inner?.cancelMetadata());
  }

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
    const metadataRefreshers: Record<string, MetadataRefresh> = {};
    for (const provider of values) {
      if (provider.protocol === OPENROUTER || provider.protocol === GEMINI_GENERATE_CONTENT) {
        metadataRefreshers[provider.id] = (p, signal) => {
          const target = bindings.get(p.id)!.factory() as IAiBinding & Partial<ModelMetadataDiscovery>;
          return typeof target.refreshMetadata === "function" ? target.refreshMetadata(p, signal) : Promise.resolve([]);
        };
      }
      if (provider.modelSource === AiModelSource.Discovered) {
        discoverers[provider.id] = async (p) => {
          const binding: Discovering = bindings.get(p.id)!.factory();
          if (typeof binding.discover !== "function") {
            throw new TypeError(`provider '${p.id}' is discovered, but its binding cannot discover`);
          }
          return binding.discover(p);
        };
      }
      const DESCRIBERS = providerDescribers();
      const describe = Object.hasOwn(DESCRIBERS, provider.protocol) ? DESCRIBERS[provider.protocol] : undefined;
      if (describe !== undefined) {
        describers[provider.id] = describe;
      }
    }
    const providerModels = models
      .map((row) => (row.entry as IModelCatalogueEntry).providerModel)
      .filter((model) => bindings.has(model.providerId));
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
    this.inner?.cancelMetadata();
    this.inner = new InMemoryCatalogue({
      providers: values,
      providerModels,
      labs: labs.values(),
      labModels: labModels.values(),
      discoverers,
      describers,
      metadataRefreshers,
    });
    this.snapshot = seen;
    return this.inner;
  }

  provider(id: string) {
    return this.current().provider(id);
  }

  metadataStatus(providerId: string) {
    return this.current().metadataStatus(providerId);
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

export function registryCatalogue(ctx: Context): IAiCatalogue {
  return new RegistryCatalogue(ctx);
}

export function registryClient(ctx: Context): AiClient {
  return new AiClient(registryCatalogue(ctx), (provider) => {
    const entry = ctx.providers.require(provider.id);
    if (!isBindingEntry(entry)) {
      throw new Error(`provider "${provider.id}" is not a binding provider`);
    }
    return entry.factory();
  }, { bindingVersion: (provider) => ctx.providers.get(provider.id) });
}
